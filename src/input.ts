import { StringDecoder } from "node:string_decoder";
import {
  deleteToLineEnd,
  deleteToLineStart,
  deleteWordBack,
  handleBackspace,
  handleDelete,
  insertChar,
  insertNewline,
  redo,
  saveUndo,
  undo,
} from "./editing.js";
import {
  bufferEnd,
  bufferStart,
  historyNext,
  historyPrev,
  lineEnd,
  lineStart,
  moveDownOrHistory,
  moveLeft,
  moveRight,
  moveUpOrHistory,
  wordLeft,
  wordRight,
} from "./navigation.js";
import { clearScreen } from "./rendering.js";
import type { EditorState, ModifiedEnterKey, TTYInput } from "./types.js";

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const ESC_TIMEOUT = 50; // ms

/** Build the key-to-action mapping based on options and callbacks */
export function buildKeyMap(
  state: EditorState,
  submit: () => void,
  cancel: () => void,
  handleEOF: () => void,
): void {
  const keyMap = state.keyMap;

  // Enter key: submit or newline based on preferNewlineOnEnter
  const enterAction = state.preferNewlineOnEnter ? () => insertNewline(state) : submit;
  const modifiedAction = state.preferNewlineOnEnter ? submit : () => insertNewline(state);

  keyMap["\r"] = enterAction;
  keyMap["\x1b[13u"] = enterAction; // kitty Enter

  // Ctrl+J: always newline regardless of preferNewlineOnEnter
  if (!state.disabledKeys.has("ctrl+j")) {
    keyMap["\n"] = () => insertNewline(state);
    keyMap["\x1b[106;5u"] = () => insertNewline(state); // kitty Ctrl+J
  }

  // Modified Enter keys
  const modifiedEnterKeys: Record<Exclude<ModifiedEnterKey, "ctrl+j">, string[]> = {
    "shift+enter": ["\x1b[13;2u"],
    "ctrl+enter": ["\x1b[13;5u"],
    "cmd+enter": ["\x1b[13;9u"],
    "alt+enter": ["\x1b\r", "\x1b[13;3u"],
  };

  for (const [name, seqs] of Object.entries(modifiedEnterKeys)) {
    if (!state.disabledKeys.has(name as ModifiedEnterKey)) {
      for (const seq of seqs) {
        keyMap[seq] = modifiedAction;
      }
    }
  }

  // Cancel / EOF
  keyMap["\x03"] = cancel; // Ctrl+C
  keyMap["\x1b[99;5u"] = cancel; // kitty Ctrl+C
  keyMap["\x04"] = handleEOF; // Ctrl+D
  keyMap["\x1b[100;5u"] = handleEOF; // kitty Ctrl+D

  // Editing
  keyMap["\x7f"] = () => handleBackspace(state);
  keyMap["\b"] = () => handleBackspace(state);
  keyMap["\x17"] = () => deleteWordBack(state); // Ctrl+W
  keyMap["\x1b[119;5u"] = () => deleteWordBack(state); // kitty Ctrl+W
  keyMap["\x1b[3~"] = () => handleDelete(state); // Delete key
  keyMap["\x15"] = () => deleteToLineStart(state); // Ctrl+U
  keyMap["\x1b[117;5u"] = () => deleteToLineStart(state); // kitty Ctrl+U
  keyMap["\x0b"] = () => deleteToLineEnd(state); // Ctrl+K
  keyMap["\x1b[107;5u"] = () => deleteToLineEnd(state); // kitty Ctrl+K

  // Undo / Redo
  keyMap["\x1a"] = () => undo(state); // Ctrl+Z
  keyMap["\x1b[122;5u"] = () => undo(state); // kitty Ctrl+Z
  keyMap["\x1b[122;9u"] = () => undo(state); // kitty Cmd+Z
  keyMap["\x1b[122;6u"] = () => redo(state); // kitty Ctrl+Shift+Z
  keyMap["\x1b[122;10u"] = () => redo(state); // kitty Cmd+Shift+Z
  keyMap["\x19"] = () => redo(state); // Ctrl+Y
  keyMap["\x1b[121;5u"] = () => redo(state); // kitty Ctrl+Y
  keyMap["\x1b[121;9u"] = () => redo(state); // kitty Cmd+Y

  // Clear screen
  keyMap["\x0c"] = () => clearScreen(state); // Ctrl+L
  keyMap["\x1b[108;5u"] = () => clearScreen(state); // kitty Ctrl+L

  // Arrow keys (with history support)
  keyMap["\x1b[A"] = () => moveUpOrHistory(state);
  keyMap["\x1b[B"] = () => moveDownOrHistory(state);
  keyMap["\x1b[C"] = () => moveRight(state);
  keyMap["\x1b[D"] = () => moveLeft(state);

  // Alt+Arrow
  keyMap["\x1b[1;3C"] = () => wordRight(state);
  keyMap["\x1b[1;3D"] = () => wordLeft(state);
  keyMap["\x1b[1;3A"] = () => historyPrev(state);
  keyMap["\x1b[1;3B"] = () => historyNext(state);

  // Ctrl+Arrow (line/buffer navigation)
  keyMap["\x1b[1;5C"] = () => lineEnd(state);
  keyMap["\x1b[1;5D"] = () => lineStart(state);
  keyMap["\x1b[1;5A"] = () => bufferStart(state);
  keyMap["\x1b[1;5B"] = () => bufferEnd(state);

  // Ctrl+P/N (history navigation)
  keyMap["\x10"] = () => historyPrev(state); // Ctrl+P
  keyMap["\x1b[112;5u"] = () => historyPrev(state); // kitty Ctrl+P
  keyMap["\x0e"] = () => historyNext(state); // Ctrl+N
  keyMap["\x1b[110;5u"] = () => historyNext(state); // kitty Ctrl+N

  // PageUp/PageDown (history navigation)
  keyMap["\x1b[5~"] = () => historyPrev(state); // PageUp
  keyMap["\x1b[6~"] = () => historyNext(state); // PageDown

  // macOS Option+Arrow
  keyMap["\x1bb"] = () => wordLeft(state); // ESC+b
  keyMap["\x1bf"] = () => wordRight(state); // ESC+f

  // Cmd+Arrow (kitty protocol: super modifier = 9)
  keyMap["\x1b[1;9D"] = () => lineStart(state);
  keyMap["\x1b[1;9C"] = () => lineEnd(state);
  keyMap["\x1b[1;9A"] = () => bufferStart(state);
  keyMap["\x1b[1;9B"] = () => bufferEnd(state);

  // Cmd+Arrow (macOS: sent as Ctrl+A/E)
  keyMap["\x01"] = () => lineStart(state); // Ctrl+A
  keyMap["\x1b[97;5u"] = () => lineStart(state); // kitty Ctrl+A
  keyMap["\x05"] = () => lineEnd(state); // Ctrl+E
  keyMap["\x1b[101;5u"] = () => lineEnd(state); // kitty Ctrl+E

  // Home/End
  keyMap["\x1b[H"] = () => lineStart(state);
  keyMap["\x1b[F"] = () => lineEnd(state);
}

// --- Paste handling ---

function processPaste(state: EditorState, text: string): void {
  const normalized = text.replace(/\r\n|\r/g, "\n");
  for (const ch of normalized) {
    if (ch === "\n") {
      insertNewline(state);
    } else if (ch.charCodeAt(0) >= 32) {
      insertChar(state, ch);
    }
  }
}

/** Process an input sequence: handle paste markers, key map lookups, and character insertion */
export function processInput(state: EditorState, seq: string): void {
  // Paste start marker
  const startIdx = seq.indexOf(PASTE_START);
  if (startIdx !== -1) {
    if (startIdx > 0) processInput(state, seq.slice(0, startIdx));
    saveUndo(state);
    state.isPasting = true;
    if (state.historyArrowAttempt > 0) state.historyArrowAttempt = 0;
    const after = seq.slice(startIdx + PASTE_START.length);
    if (after) processInput(state, after);
    return;
  }

  // Paste end marker
  const endIdx = seq.indexOf(PASTE_END);
  if (endIdx !== -1) {
    if (endIdx > 0) processPaste(state, seq.slice(0, endIdx));
    state.isPasting = false;
    // Re-render once after paste to apply highlight/styledInput
    clearScreen(state);
    const after = seq.slice(endIdx + PASTE_END.length);
    if (after) processInput(state, after);
    return;
  }

  // During paste, insert everything as text
  if (state.isPasting) {
    processPaste(state, seq);
    return;
  }

  // Normal key processing
  const handler = state.keyMap[seq];
  if (handler) {
    const prevAttempt = state.historyArrowAttempt;
    handler();
    // Reset double-press counter if the handler didn't touch it
    if (state.historyArrowAttempt === prevAttempt && prevAttempt > 0) {
      state.historyArrowAttempt = 0;
    }
    return;
  }

  // Ignore unknown escape sequences
  if (seq.startsWith("\x1b")) {
    if (state.historyArrowAttempt > 0) state.historyArrowAttempt = 0;
    return;
  }

  // Regular characters
  if (state.historyArrowAttempt > 0) state.historyArrowAttempt = 0;
  for (const ch of seq) {
    if (ch.charCodeAt(0) >= 32) insertChar(state, ch);
  }
}

function flushEscBuffer(state: EditorState): void {
  state.escTimer = null;
  const buf = state.escBuffer;
  state.escBuffer = "";
  if (state.isPasting) {
    // the held text was paste text waiting for a possible marker, not a key
    processPaste(state, buf);
    return;
  }
  const handler = state.keyMap[buf];
  if (handler) {
    const prevAttempt = state.historyArrowAttempt;
    handler();
    if (state.historyArrowAttempt === prevAttempt && prevAttempt > 0) {
      state.historyArrowAttempt = 0;
    }
  } else if (state.historyArrowAttempt > 0) {
    state.historyArrowAttempt = 0;
  }
}

/** Keys that arrived in the same chunk as the key ending the previous read, and the stream's decoder */
interface PendingInput {
  text: string;
  decoder: StringDecoder;
}

const pendingByInput = new WeakMap<TTYInput, PendingInput>();

/** Per input stream: parked keys plus the UTF-8 decoder, so a code point cut across chunks or reads survives */
function entryFor(input: TTYInput): PendingInput {
  let entry = pendingByInput.get(input);
  if (!entry) {
    entry = { text: "", decoder: new StringDecoder("utf8") };
    pendingByInput.set(input, entry);
  }
  return entry;
}

/**
 * Resolve the token starting at `start`, or null when the text ends inside a
 * sequence that a later chunk may complete (held in escBuffer until the
 * timeout flushes it). While a paste is on, the grammar does not run: the
 * two paste markers are the only sequences known, everything else is paste
 * text. Otherwise tokens follow the terminal grammar: paste markers and
 * CSI (ESC [ parameters intermediates final), SS3 (ESC O char), string
 * sequences such as OSC and DCS (ESC ] P X ^ _ ... BEL or ESC \\), ESC plus
 * one code point, control characters, and runs of printable text (a
 * surrogate pair stays whole).
 */
function nextToken(
  state: EditorState,
  text: string,
  start: number,
): { token: string; end: number } | null {
  if (state.isPasting) {
    // Inside a paste the grammar does not run: PASTE_END ends the paste and
    // the rest is paste text for processPaste, which splits on PASTE_START
    // itself. A trailing piece that may still grow into a marker waits for
    // the next chunk; a whole trailing PASTE_START does not (processInput
    // consumes it), which is why the prefix check excludes the full length.
    const endIdx = text.indexOf(PASTE_END, start);
    if (endIdx === start) return { token: PASTE_END, end: start + PASTE_END.length };
    if (endIdx !== -1) return { token: text.slice(start, endIdx), end: endIdx };
    const esc = text.lastIndexOf("\x1b");
    if (esc >= start) {
      const tail = text.slice(esc);
      if (
        tail.length < PASTE_START.length &&
        (PASTE_START.startsWith(tail) || PASTE_END.startsWith(tail))
      ) {
        if (esc === start) return null;
        return { token: text.slice(start, esc), end: esc };
      }
    }
    return { token: text.slice(start), end: text.length };
  }
  const code = text.charCodeAt(start);
  if (code === 0x1b) {
    const next = start + 1;
    if (next >= text.length) return null; // lone ESC: the sequence may continue in the next chunk
    const intro = text.charCodeAt(next);
    if (intro === 0x5b) {
      let i = next + 1;
      while (i < text.length && text.charCodeAt(i) >= 0x30 && text.charCodeAt(i) <= 0x3f) i += 1;
      while (i < text.length && text.charCodeAt(i) >= 0x20 && text.charCodeAt(i) <= 0x2f) i += 1;
      if (i >= text.length) return null; // incomplete CSI
      if (text.charCodeAt(i) >= 0x40 && text.charCodeAt(i) <= 0x7e) i += 1;
      return { token: text.slice(start, i), end: i };
    }
    if (intro === 0x4f) {
      // SS3: ESC O + one code point
      if (next + 1 >= text.length) return null;
      const ss3 = text.codePointAt(next + 1) as number;
      const end = next + 1 + (ss3 > 0xffff ? 2 : 1);
      return { token: text.slice(start, end), end };
    }
    if (intro === 0x5d || intro === 0x50 || intro === 0x58 || intro === 0x5e || intro === 0x5f) {
      // String sequence (OSC, DCS, SOS, PM, APC): through BEL or ST (ESC \).
      // A reply from the terminal is never typed text, so it is dropped whole.
      let i = next + 1;
      while (i < text.length) {
        const c = text.charCodeAt(i);
        if (c === 0x07) return { token: text.slice(start, i + 1), end: i + 1 };
        if (c === 0x1b && text.charCodeAt(i + 1) === 0x5c)
          return { token: text.slice(start, i + 2), end: i + 2 };
        i += 1;
      }
      return null; // unterminated: held for the next chunk or the ESC timeout
    }
    const cp = text.codePointAt(next) as number;
    const end = next + (cp > 0xffff ? 2 : 1);
    return { token: text.slice(start, end), end };
  }
  if (code < 0x20 || code === 0x7f) {
    return { token: text.slice(start, start + 1), end: start + 1 };
  }
  let i = start + 1;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) break;
    i += 1;
  }
  return { token: text.slice(start, i), end: i };
}

/**
 * Dispatch tokens until the text is consumed, an incomplete tail is held, or
 * a key ends the read. When the read ends (submit/cancel/EOF), the rest is
 * parked for the next readMultiline call on the same input stream; otherwise
 * an incomplete tail is held in escBuffer and flushed after ESC_TIMEOUT.
 * A deadline belongs to one held tail: a tail that is still growing keeps
 * its timer, a tail that is complete starts nothing, and a new tail that
 * begins after a complete one gets a timer of its own. A sequence has
 * ESC_TIMEOUT in all, from its first byte.
 */
function dispatchTokens(state: EditorState, input: TTYInput, text: string): void {
  let pos = 0;
  while (pos < text.length) {
    const tok = nextToken(state, text, pos);
    if (!tok) break;
    pos = tok.end;
    processInput(state, tok.token);
    if (state.readEnded) break;
  }
  const rest = text.slice(pos);
  if (state.readEnded) {
    if (rest) {
      const entry = entryFor(input);
      entry.text = rest + entry.text;
    }
    return;
  }
  if (!rest) {
    // the held tail was consumed: its deadline no longer matters
    if (state.escTimer) {
      clearTimeout(state.escTimer);
      state.escTimer = null;
    }
    return;
  }
  state.escBuffer = rest;
  if (pos > 0) {
    // a new tail that begins after a complete token: a deadline of its own
    if (state.escTimer) {
      clearTimeout(state.escTimer);
    }
    state.escTimer = setTimeout(() => flushEscBuffer(state), ESC_TIMEOUT);
  } else if (!state.escTimer) {
    // the tail only grew: its deadline stays
    state.escTimer = setTimeout(() => flushEscBuffer(state), ESC_TIMEOUT);
  }
}

/** Feed keys parked by a previous read into this one; called once the read is set up */
export function drainPendingInput(state: EditorState, input: TTYInput): void {
  const entry = pendingByInput.get(input);
  if (!entry || !entry.text) return;
  const pending = entry.text;
  entry.text = "";
  dispatchTokens(state, input, pending);
}

/** Handle raw data from the input stream: decode UTF-8 across chunks, then dispatch tokenized keys */
export function onData(state: EditorState, input: TTYInput, data: Buffer): void {
  const text = entryFor(input).decoder.write(data);
  let combined = text;
  if (state.escBuffer) {
    // the tail's deadline stays: what joins it does not move it
    combined = state.escBuffer + text;
    state.escBuffer = "";
  }
  dispatchTokens(state, input, combined);
}
