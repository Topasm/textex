# Remote project server

`npm run build:remote-server` places the headless Linux servers for SSH
projects here, one per architecture:

- `textex-remote-server-x86_64-linux`
- `textex-remote-server-aarch64-linux`

They are build outputs and must not be committed. The desktop app bundles this
directory and uploads the matching server when the user opens a remote project.
