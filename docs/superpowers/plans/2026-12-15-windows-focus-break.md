# Windows focus break

At a real completion, hold the Windows focus engine until 15 seconds of grace and a default 1-minute break have passed. Keep the existing completion card, sound and history/reward independent. Cancel via the visible button, focused Escape or normal window close. Resume the existing automatic/manual mode only after fresh input or an explicit start.

Native timer owns monotonic deadlines and generation invalidation. A separate short-lived worker prepares ordinary transparent, topmost windows on the monitor work set and shows them at the deadline. There are no OS locks, hooks or keyboard capture outside the focused window. If the desktop locks, timestamps jump after sleep, or view preparation fails, release and remove overlays. The React view owns only visual countdown and its accessible dismiss control.

Checks: first fail unit tests for deadline/duplicate/cancel/expiry, fresh-input gating, persisted defaults and settings preservation. Then run native-model checks and npm tests/build. Exercise the real React entry point in a browser. Verify a Windows package as a Windows PE only if it can be assembled in the permitted environment; document native behaviors not tested.
