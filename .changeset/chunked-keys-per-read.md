---
"@toiroakr/read-multiline": patch
---

Keys that arrive together in one chunk (when the process is busy, a key repeats, or the connection delivers several keystrokes at once) were dropped or corrupted: an Enter, Backspace or Escape sharing a chunk with typed text was ignored, a multi-line paste sent without bracketed paste markers lost its newlines, and a key sequence or UTF-8 character cut across two chunks turned into garbage. Input is now tokenized by the terminal grammar across chunk boundaries, so every key in a chunk is processed, torn sequences are reassembled, and keys typed after the one that ended a read are carried over to the next `readMultiline` call on the same stream. Replies from the terminal that are not keystrokes — OSC, DCS and similar string sequences — are dropped whole. A bracketed paste is no longer derailed by escape-like text inside it, and typed words like `constructor` are no longer swallowed by the key map.
