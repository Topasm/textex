//! Framing shared by the desktop client and the remote project server.
//!
//! Both sides exchange messages over the SSH process's stdin and stdout. A
//! message is `[u32 json length][u32 body length][json][body]` in little-endian
//! order; the body carries file bytes without a JSON or base64 detour.
//!
//! Messages travel as `[u8 flags][u32 length][payload]` packets in two lanes.
//! Each lane keeps its order, and urgent packets go between those of a bulk
//! message, so a large file does not hold up the reply to a save.

use std::io::{self, Read, Write};

use flate2::{read::DeflateDecoder, write::DeflateEncoder, Compression};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::mpsc,
};

/// Printed once by the server. The client skips anything a login shell prints
/// before it, and refuses a server that speaks a different protocol.
pub const PREAMBLE: &[u8] = b"\nTEXTEX-REMOTE-PROTOCOL 2\n";

/// Covers the largest compiled PDF transfer with room for its JSON header.
const MAX_MESSAGE_BYTES: usize = 300 * 1024 * 1024;
const LENGTHS_BYTES: usize = 8;
const MAX_PACKET_BYTES: usize = 64 * 1024;
/// Below this, compressing saves no noticeable time.
const MIN_COMPRESSED_BYTES: usize = 16 * 1024;

const FLAG_BULK: u8 = 1;
const FLAG_LAST: u8 = 1 << 1;
const FLAG_COMPRESSED: u8 = 1 << 2;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Lane {
    Urgent,
    Bulk,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Request {
    pub id: u64,
    pub command: String,
    pub args: Value,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Reply {
    pub id: u64,
    #[serde(flatten)]
    pub payload: ReplyPayload,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ReplyPayload {
    /// An intermediate event of a request that streams progress.
    Event(Value),
    Ok(Value),
    /// The command succeeded and its result is the frame body.
    Raw(()),
    /// A serialized `AppError`, passed to the renderer unchanged.
    Err(Value),
}

pub fn encode(message: &impl Serialize, body: &[u8]) -> io::Result<Vec<u8>> {
    let json = serde_json::to_vec(message)?;
    if json.len().saturating_add(body.len()) > MAX_MESSAGE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "remote message exceeds 300 MiB",
        ));
    }
    let mut encoded = Vec::with_capacity(LENGTHS_BYTES + json.len() + body.len());
    encoded.extend_from_slice(&(json.len() as u32).to_le_bytes());
    encoded.extend_from_slice(&(body.len() as u32).to_le_bytes());
    encoded.extend_from_slice(&json);
    encoded.extend_from_slice(body);
    Ok(encoded)
}

fn decode(mut encoded: Vec<u8>) -> io::Result<(Vec<u8>, Vec<u8>)> {
    let Some((lengths, content)) = encoded.split_first_chunk::<LENGTHS_BYTES>() else {
        return Err(invalid("remote message is too short"));
    };
    let [j0, j1, j2, j3, b0, b1, b2, b3] = *lengths;
    let json_length = u32::from_le_bytes([j0, j1, j2, j3]) as usize;
    let body_length = u32::from_le_bytes([b0, b1, b2, b3]) as usize;
    if json_length.checked_add(body_length) != Some(content.len()) {
        return Err(invalid("remote message has a wrong length"));
    }
    let body = encoded.split_off(LENGTHS_BYTES + json_length);
    encoded.drain(..LENGTHS_BYTES);
    Ok((encoded, body))
}

fn invalid(detail: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, detail)
}

/// A message ready to be cut into packets.
struct Packed {
    bytes: Vec<u8>,
    sent: usize,
    flags: u8,
}

impl Packed {
    /// Compresses large text. Raw bodies are PDFs and images, which are
    /// compressed already.
    async fn new(encoded: Vec<u8>, lane: Lane) -> io::Result<Self> {
        let flags = match lane {
            Lane::Urgent => 0,
            Lane::Bulk => FLAG_BULK,
        };
        let has_body = encoded
            .get(4..LENGTHS_BYTES)
            .is_some_and(|length| length != [0; 4]);
        if has_body || encoded.len() < MIN_COMPRESSED_BYTES {
            return Ok(Self {
                bytes: encoded,
                sent: 0,
                flags,
            });
        }
        tokio::task::spawn_blocking(move || {
            let mut encoder = DeflateEncoder::new(Vec::new(), Compression::fast());
            encoder.write_all(&encoded)?;
            let compressed = encoder.finish()?;
            let helps = compressed.len() < encoded.len() / 10 * 9;
            Ok(Self {
                bytes: if helps { compressed } else { encoded },
                sent: 0,
                flags: if helps {
                    flags | FLAG_COMPRESSED
                } else {
                    flags
                },
            })
        })
        .await
        .map_err(io::Error::other)?
    }

    /// Returns whether the message is complete.
    async fn write_packet(&mut self, writer: &mut (impl AsyncWrite + Unpin)) -> io::Result<bool> {
        let rest = &self.bytes[self.sent..];
        let payload = &rest[..rest.len().min(MAX_PACKET_BYTES)];
        let last = payload.len() == rest.len();
        let flags = if last {
            self.flags | FLAG_LAST
        } else {
            self.flags
        };
        let mut packet = Vec::with_capacity(5 + payload.len());
        packet.push(flags);
        packet.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        packet.extend_from_slice(payload);
        writer.write_all(&packet).await?;
        writer.flush().await?;
        self.sent += payload.len();
        Ok(last)
    }
}

/// Queues encoded messages for the `MessageWriter` created with it.
#[derive(Clone)]
pub struct MessageSender {
    urgent: mpsc::UnboundedSender<Vec<u8>>,
    bulk: mpsc::UnboundedSender<Vec<u8>>,
}

pub struct MessageWriter {
    urgent: mpsc::UnboundedReceiver<Vec<u8>>,
    bulk: mpsc::UnboundedReceiver<Vec<u8>>,
}

pub fn message_queue() -> (MessageSender, MessageWriter) {
    let (urgent, urgent_messages) = mpsc::unbounded_channel();
    let (bulk, bulk_messages) = mpsc::unbounded_channel();
    (
        MessageSender { urgent, bulk },
        MessageWriter {
            urgent: urgent_messages,
            bulk: bulk_messages,
        },
    )
}

impl MessageSender {
    /// Whether the writer stopped, for example because the stream broke.
    #[cfg(feature = "desktop")]
    pub fn is_closed(&self) -> bool {
        self.urgent.is_closed()
    }

    pub fn send(&self, encoded: Vec<u8>, lane: Lane) -> io::Result<()> {
        match lane {
            Lane::Urgent => &self.urgent,
            Lane::Bulk => &self.bulk,
        }
        .send(encoded)
        .map_err(|_| io::ErrorKind::BrokenPipe.into())
    }
}

impl MessageWriter {
    /// Runs until every sender is dropped or the stream fails.
    pub async fn run(self, writer: &mut (impl AsyncWrite + Unpin)) -> io::Result<()> {
        let Self {
            mut urgent,
            mut bulk,
        } = self;
        // Compressing in its own task keeps urgent messages moving meanwhile.
        let (packed_sender, mut packed) = mpsc::channel(1);
        tokio::spawn(async move {
            while let Some(encoded) = bulk.recv().await {
                let message = Packed::new(encoded, Lane::Bulk).await;
                if packed_sender.send(message).await.is_err() {
                    return;
                }
            }
        });
        let mut current: Option<Packed> = None;
        loop {
            tokio::select! {
                biased;
                Some(encoded) = urgent.recv() => {
                    let mut message = Packed::new(encoded, Lane::Urgent).await?;
                    while !message.write_packet(writer).await? {}
                }
                Some(message) = packed.recv(), if current.is_none() => current = Some(message?),
                () = std::future::ready(()), if current.is_some() => {
                    if let Some(message) = &mut current {
                        if message.write_packet(writer).await? {
                            current = None;
                        }
                    }
                }
                else => return Ok(()),
            }
        }
    }
}

pub struct MessageReader<R> {
    reader: R,
    urgent: Vec<u8>,
    bulk: Vec<u8>,
}

impl<R: AsyncRead + Unpin> MessageReader<R> {
    pub fn new(reader: R) -> Self {
        Self {
            reader,
            urgent: Vec::new(),
            bulk: Vec::new(),
        }
    }

    /// Returns the JSON and body of the next complete message, or `None` when
    /// the peer closed the stream between two messages.
    pub async fn next(&mut self) -> io::Result<Option<(Vec<u8>, Vec<u8>)>> {
        loop {
            let mut flags = [0_u8; 1];
            if self.reader.read(&mut flags).await? == 0 {
                if self.urgent.is_empty() && self.bulk.is_empty() {
                    return Ok(None);
                }
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            let [flags] = flags;
            let length = self.reader.read_u32_le().await? as usize;
            if flags & !(FLAG_BULK | FLAG_LAST | FLAG_COMPRESSED) != 0 || length > MAX_PACKET_BYTES
            {
                return Err(invalid("malformed remote packet"));
            }
            let message = if flags & FLAG_BULK == 0 {
                &mut self.urgent
            } else {
                &mut self.bulk
            };
            if message.len() + length > LENGTHS_BYTES + MAX_MESSAGE_BYTES {
                return Err(invalid("remote message exceeds 300 MiB"));
            }
            let received = (&mut self.reader)
                .take(length as u64)
                .read_to_end(message)
                .await?;
            if received != length {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            if flags & FLAG_LAST == 0 {
                continue;
            }
            let message = std::mem::take(message);
            let message = if flags & FLAG_COMPRESSED == 0 {
                message
            } else {
                tokio::task::spawn_blocking(move || {
                    decompress(&message, LENGTHS_BYTES + MAX_MESSAGE_BYTES)
                })
                .await
                .map_err(io::Error::other)??
            };
            return decode(message).map(Some);
        }
    }
}

/// Stops at the limit, so a small message cannot expand without bound.
fn decompress(compressed: &[u8], limit: usize) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    DeflateDecoder::new(compressed)
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(invalid("remote message exceeds 300 MiB"));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    async fn write_all(messages: Vec<(Vec<u8>, Lane)>) -> Vec<u8> {
        let (sender, writer) = message_queue();
        for (message, lane) in messages {
            sender.send(message, lane).unwrap();
        }
        drop(sender);
        let mut stream = Vec::new();
        writer.run(&mut stream).await.unwrap();
        stream
    }

    fn incompressible(length: usize) -> Vec<u8> {
        let mut state = 1_u32;
        std::iter::repeat_with(|| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            state as u8
        })
        .take(length)
        .collect()
    }

    #[tokio::test]
    async fn messages_round_trip_json_and_bytes() {
        let reply = |id, payload| Reply { id, payload };
        let pdf = incompressible(MAX_PACKET_BYTES * 2);
        let text = "한글 데이터,1.25\n".repeat(20_000);
        let raw = encode(&reply(7, ReplyPayload::Raw(())), &pdf).unwrap();
        let large = encode(&reply(8, ReplyPayload::Ok(json!(text))), b"").unwrap();
        for lane in [Lane::Urgent, Lane::Bulk] {
            let stream = write_all(vec![(raw.clone(), lane), (large.clone(), lane)]).await;
            assert!(stream.len() < pdf.len() + large.len() / 10);
            let mut reader = MessageReader::new(stream.as_slice());

            let (first, body) = reader.next().await.unwrap().unwrap();
            let first: Reply = serde_json::from_slice(&first).unwrap();
            assert_eq!(first.id, 7);
            assert!(matches!(first.payload, ReplyPayload::Raw(())));
            assert!(body == pdf);

            let (second, body) = reader.next().await.unwrap().unwrap();
            let second: Reply = serde_json::from_slice(&second).unwrap();
            assert!(matches!(second.payload, ReplyPayload::Ok(value) if value == json!(text)));
            assert!(body.is_empty());
            assert!(reader.next().await.unwrap().is_none());
        }
    }

    #[tokio::test]
    async fn a_small_reply_overtakes_a_large_one_in_transfer() {
        let (sender, writer) = message_queue();
        // Smaller than the message, so the writer stalls in the middle of it.
        let (mut output, input) = tokio::io::duplex(MAX_PACKET_BYTES);
        let writing = tokio::spawn(async move { writer.run(&mut output).await });
        let large = incompressible(MAX_PACKET_BYTES * 20);
        sender
            .send(encode(&json!("large"), &large).unwrap(), Lane::Bulk)
            .unwrap();
        sender
            .send(encode(&json!("after"), b"").unwrap(), Lane::Bulk)
            .unwrap();
        let mut reader = MessageReader::new(input);
        // The transfer has begun before the small reply is queued.
        let mut first = [0_u8; 1];
        reader.reader.read_exact(&mut first).await.unwrap();
        sender
            .send(encode(&json!("saved"), b"").unwrap(), Lane::Urgent)
            .unwrap();
        drop(sender);
        let length = reader.reader.read_u32_le().await.unwrap() as usize;
        reader.bulk = vec![0; length];
        reader.reader.read_exact(&mut reader.bulk).await.unwrap();

        let mut order = Vec::new();
        while let Some((json, body)) = reader.next().await.unwrap() {
            order.push(String::from_utf8(json).unwrap());
            assert!(body.is_empty() || body == large);
        }
        assert_eq!(order, [r#""saved""#, r#""large""#, r#""after""#]);
        writing.await.unwrap().unwrap();
    }

    #[tokio::test]
    async fn truncated_and_malformed_packets_are_rejected() {
        let message = encode(&json!({"id": 1}), b"body").unwrap();
        let stream = write_all(vec![(message, Lane::Bulk)]).await;
        let truncated = &stream[..stream.len() - 1];
        assert!(MessageReader::new(truncated).next().await.is_err());

        // The stream ends between two packets of one message.
        let mut unfinished = stream.clone();
        unfinished[0] &= !FLAG_LAST;
        assert!(MessageReader::new(unfinished.as_slice())
            .next()
            .await
            .is_err());

        let oversized = [0xff_u8; 8];
        assert!(MessageReader::new(oversized.as_slice())
            .next()
            .await
            .is_err());

        let mut wrong_length = stream;
        wrong_length[5] += 1;
        assert!(MessageReader::new(wrong_length.as_slice())
            .next()
            .await
            .is_err());
    }

    #[test]
    fn decompression_stops_at_the_limit() {
        let mut encoder = DeflateEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(&[0; 100_000]).unwrap();
        let compressed = encoder.finish().unwrap();
        assert!(decompress(&compressed, 99_999).is_err());
        assert_eq!(decompress(&compressed, 100_000).unwrap().len(), 100_000);
    }
}
