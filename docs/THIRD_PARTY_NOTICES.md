# Third-party notices

## Lyceum terminal backend

NERITH's native PTY terminal backend and teardown tracking are adapted from [Lyceum](https://github.com/jake-w-liu/Lyceum), copyright (c) 2026 Jake W. Liu, under the MIT License. The session manager, bounded input/output queues, output batching, acknowledgement-based backpressure and terminal lifecycle tests originate from Lyceum. NERITH-specific workspace trust, workspace-scoped working-directory validation and session limits are added on top.

The read-only Git status parser in `src-tauri/src/git.rs` was also adapted from Lyceum's MIT-licensed `src-tauri/src/git.rs`. NERITH's version is intentionally narrower: it reports branch and working-tree status only, scopes paths to the selected workspace (including when the workspace is a subdirectory of a repository), and does not stage, commit, push or pull.

MIT License

Copyright (c) 2026 Jake W. Liu

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.


CCXT Rust (`ccxt` and `ccxt-pro`) is included as a dependency under MIT; the complete notice is in the repository-root `THIRD_PARTY_NOTICES.md`. keyring-rs is used under its MIT license option for native credential storage; its notice is also included in the repository-root file.
