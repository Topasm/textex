//! Framing shared by the desktop client and the remote project server.
//!
//! Both sides exchange frames over the SSH process's stdin and stdout. Every
//! frame is `[u32 json length][u32 body length][json][body]` in little-endian
//! order; the body carries file bytes without a JSON or base64 detour.

use std::io;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// Printed once by the server. The client skips anything a login shell prints
/// before it, and refuses a server that speaks a different protocol.
pub const PREAMBLE: &[u8] = b"\nTEXTEX-REMOTE-PROTOCOL 1\n";

/// Covers the largest compiled PDF transfer with room for its JSON header.
const MAX_FRAME_BYTES: usize = 300 * 1024 * 1024;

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
    if json.len().saturating_add(body.len()) > MAX_FRAME_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "remote message exceeds 300 MiB",
        ));
    }
    let mut frame = Vec::with_capacity(8 + json.len() + body.len());
    frame.extend_from_slice(&(json.len() as u32).to_le_bytes());
    frame.extend_from_slice(&(body.len() as u32).to_le_bytes());
    frame.extend_from_slice(&json);
    frame.extend_from_slice(body);
    Ok(frame)
}

/// Returns `None` when the peer closed the stream between two frames.
pub async fn read_frame(
    reader: &mut (impl AsyncRead + Unpin),
) -> io::Result<Option<(Vec<u8>, Vec<u8>)>> {
    let mut first = [0_u8; 1];
    if reader.read(&mut first).await? == 0 {
        return Ok(None);
    }
    let mut rest = [0_u8; 7];
    reader.read_exact(&mut rest).await?;
    let json_length = u32::from_le_bytes([first[0], rest[0], rest[1], rest[2]]) as usize;
    let body_length = u32::from_le_bytes([rest[3], rest[4], rest[5], rest[6]]) as usize;
    if json_length.saturating_add(body_length) > MAX_FRAME_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "remote message exceeds 300 MiB",
        ));
    }
    Ok(Some((
        read_bytes(reader, json_length).await?,
        read_bytes(reader, body_length).await?,
    )))
}

/// Grows with the received data, so a corrupt length cannot reserve memory.
async fn read_bytes(reader: &mut (impl AsyncRead + Unpin), length: usize) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.take(length as u64).read_to_end(&mut bytes).await?;
    if bytes.len() != length {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    Ok(bytes)
}

pub async fn write_frame(writer: &mut (impl AsyncWrite + Unpin), frame: &[u8]) -> io::Result<()> {
    writer.write_all(frame).await?;
    writer.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn frames_round_trip_json_and_bytes() {
        let reply = Reply {
            id: 7,
            payload: ReplyPayload::Raw(()),
        };
        let mut stream = encode(&reply, b"%PDF-\0\xff").unwrap();
        stream.extend(
            encode(
                &Reply {
                    id: 8,
                    payload: ReplyPayload::Ok(json!(["한글.tex"])),
                },
                b"",
            )
            .unwrap(),
        );
        let mut reader = stream.as_slice();

        let (first, body) = read_frame(&mut reader).await.unwrap().unwrap();
        let first: Reply = serde_json::from_slice(&first).unwrap();
        assert_eq!(first.id, 7);
        assert!(matches!(first.payload, ReplyPayload::Raw(())));
        assert_eq!(body, b"%PDF-\0\xff");

        let (second, _) = read_frame(&mut reader).await.unwrap().unwrap();
        let second: Reply = serde_json::from_slice(&second).unwrap();
        assert!(matches!(second.payload, ReplyPayload::Ok(value) if value == json!(["한글.tex"])));
        assert!(read_frame(&mut reader).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn truncated_and_oversized_frames_are_rejected() {
        let frame = encode(&json!({"id": 1}), b"body").unwrap();
        assert!(read_frame(&mut &frame[..frame.len() - 1]).await.is_err());
        assert!(read_frame(&mut [0xff_u8; 8].as_slice()).await.is_err());
    }
}
