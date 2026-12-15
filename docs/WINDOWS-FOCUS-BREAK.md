# Windows focus break

- A completed focus cycle shows the existing completion notice and reward. Fifteen seconds later, an ordinary topmost overlay dims the connected displays. The default break is one minute; Settings → Break length sets 1–30 minutes (next break).
- Settings → Full-screen break toggles this overlay. The default is ON. Turning it OFF cancels a pending or current full-screen break, keeps the selected length, and keeps the ordinary completion notification and work tracking. Turning it back ON takes effect on the next completion.
- Use “Skip this break” or Escape while the overlay has focus to end only this break. “Turn off future breaks” immediately closes the break on successful save and disables future full-screen breaks. A failed save keeps the one-time skip controls available. Windows may keep keyboard focus with the current app; in that case click the cancel button. Normal application switching, secure desktop, and system shortcuts are not intercepted. Alt+F4 over the overlay ends the break. Other apps cannot receive clicks through the dimmed areas while it is on top.
- Grace/break seconds don't go into focus history. After the overlay closes, new input re-arms the existing automatic or manual timer mode. Restart resumes the ordinary focus checkpoint, not an interrupted break.

## Native Windows validation checklist

1. Start with the regular timer (or build debug and use the existing `AMBIENT_DEBUG_SECONDS=5` option for shorter work sessions). Complete it while active and confirm the old notice first, then the overlay after 15 seconds. Check automatic close at 60 seconds without input.
2. While an underlying app is visible, click outside the cancel button and confirm that the click is not delivered to it. Repeat on another monitor, including one with a different scale and negative desktop coordinates.
3. Repeat with button, Escape and Alt+F4. Press Alt+Tab and Win+L during separate cycles to confirm Windows still handles them; test unplugging a display and sleep/wake during both the delay and the overlay.
4. Confirm one completion only, no history time during grace/break, and counting only after new input. Change the rest to two minutes, reboot the app and check the setting and existing history. In manual mode before ever pressing Start, the normal app must stay waiting.

5. In Settings → Always on top, the default for older saved settings without this field is OFF. Toggle ON/OFF with a normal window overlapping the timer and its panels. Confirm persistence after restart, and verify that both the short notice and full-screen break remain topmost in either mode. From the tray choose Bring timer to front with OFF and check it raises once without changing the setting.

6. Turn Full-screen break OFF before the 15-second delay expires; then repeat during an active break (open settings before starting and use normal app switching if needed). Confirm immediate release, the small completion notice still appears while OFF, and the next work cycle records normally. After restart, turn it ON and wait until the next completion. Confirm the prior break length is still selected.

7. On the full-screen break itself, use Skip this break and confirm the next completion still starts a break. In a new break choose Turn off future breaks, check all displays are released, and confirm that Settings stays OFF after restart.
