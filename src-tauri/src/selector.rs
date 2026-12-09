use std::time::{Duration, Instant};

pub const SELECTOR_WIDTH: f64 = 112.;
pub const SELECTOR_HEIGHT: f64 = 302.;

/// Grace period after opening so the pointer can move from the timer ring
/// across the gap into the selector popup.
pub const OPEN_GRACE: Duration = Duration::from_millis(1900);

/// Grace period after the pointer leaves the selector before auto-hiding.
pub const LEAVE_GRACE: Duration = Duration::from_millis(800);

/// Failsafe timeout if the selector WebView never confirms readiness
/// (e.g. initial state IPC failure or blank WebView).
pub const UNREADY_TIMEOUT: Duration = Duration::from_millis(2500);

/// Maximum motionless hover duration without selecting a preset so a parked
/// cursor or app switch can never leave the always-on-top popup stuck forever.
pub const MAX_HOVER_IDLE: Duration = Duration::from_secs(12);

/// Interval for the scoped watchdog that runs ONLY while the selector is visible.
pub const WATCHDOG_INTERVAL: Duration = Duration::from_millis(250);

const POINTER_MARGIN: f64 = 8.0;
const POINTER_MOVE_EPSILON: f64 = 1.5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WatchdogAction {
    Continue,
    Hide(u64),
    Stop,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bounds {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

impl Bounds {
    pub fn from_rect(x: i32, y: i32, width: u32, height: u32) -> Self {
        let left = f64::from(x);
        let top = f64::from(y);
        Self {
            left,
            top,
            right: left + f64::from(width),
            bottom: top + f64::from(height),
        }
    }

    pub fn contains_with_margin(&self, x: f64, y: f64, margin: f64) -> bool {
        x >= self.left - margin
            && x <= self.right + margin
            && y >= self.top - margin
            && y <= self.bottom + margin
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WorkArea {
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub height: i32,
}

/// Position the selector adjacent to the timer without overlapping it when the
/// monitor work area allows.
pub fn selector_position(
    timer_x: i32,
    timer_y: i32,
    timer_width: i32,
    timer_height: i32,
    scale: f64,
    work_area: Option<WorkArea>,
) -> (i32, i32) {
    let width = (SELECTOR_WIDTH * scale).round() as i32;
    let height = (SELECTOR_HEIGHT * scale).round() as i32;
    let gap = (10. * scale).round() as i32;
    let mut x = timer_x - width - gap;
    let mut y = timer_y + (timer_height - height) / 2;
    if let Some(area) = work_area {
        if x < area.left {
            x = timer_x + timer_width + gap;
        }
        x = x.clamp(area.left, (area.left + area.width - width).max(area.left));
        y = y.clamp(area.top, (area.top + area.height - height).max(area.top));
    }
    (x, y)
}

#[derive(Debug, Default)]
pub struct SelectorState {
    visible: bool,
    generation: u64,
    hovered: bool,
    ready: bool,
    watchdog_active: bool,
    opened_at: Option<Instant>,
    last_activity_at: Option<Instant>,
    hide_after: Option<Instant>,
    cursor_left_at: Option<Instant>,
    last_cursor: Option<(f64, f64)>,
}

impl SelectorState {
    pub fn is_visible(&self) -> bool {
        self.visible
    }

    pub fn mark_window_created(&mut self) {
        self.ready = false;
        self.hovered = false;
    }

    pub fn mark_window_destroyed(&mut self) {
        self.ready = false;
        self.close();
    }

    /// Record that the selector window is now visible and return
    /// `(generation, should_spawn_watchdog)`.
    pub fn open(&mut self, now: Instant) -> (u64, bool) {
        let was_visible = self.visible;
        self.generation = self.generation.wrapping_add(1);
        self.visible = true;
        self.opened_at = Some(now);
        self.last_activity_at = Some(now);
        self.cursor_left_at = None;
        self.last_cursor = None;
        if !was_visible {
            self.hovered = false;
        }
        if !self.hovered {
            self.hide_after = Some(now + OPEN_GRACE);
        }
        let should_spawn = !self.watchdog_active;
        if should_spawn {
            self.watchdog_active = true;
        }
        (self.generation, should_spawn)
    }

    pub fn mark_ready(&mut self, now: Instant) {
        self.ready = true;
        if self.visible {
            self.last_activity_at = Some(now);
        }
    }

    pub fn pointer_enter(&mut self, now: Instant) {
        if !self.visible {
            return;
        }
        self.ready = true;
        self.hovered = true;
        self.hide_after = None;
        self.cursor_left_at = None;
        self.last_activity_at = Some(now);
    }

    pub fn pointer_leave(&mut self, now: Instant) {
        if !self.visible {
            return;
        }
        self.hovered = false;
        self.cursor_left_at = Some(now);
        self.hide_after = Some(now + LEAVE_GRACE);
    }

    pub fn close(&mut self) -> u64 {
        self.generation = self.generation.wrapping_add(1);
        self.visible = false;
        self.hovered = false;
        self.opened_at = None;
        self.last_activity_at = None;
        self.hide_after = None;
        self.cursor_left_at = None;
        self.last_cursor = None;
        self.generation
    }

    pub fn should_hide_window_for(&self, generation: u64) -> bool {
        !self.visible && self.generation == generation
    }

    pub fn poll(
        &mut self,
        now: Instant,
        cursor: Option<(f64, f64)>,
        selector_bounds: Option<Bounds>,
        timer_bounds: Option<Bounds>,
        locked: bool,
    ) -> WatchdogAction {
        if !self.visible {
            self.watchdog_active = false;
            return WatchdogAction::Stop;
        }
        if locked {
            let generation = self.close();
            self.watchdog_active = false;
            return WatchdogAction::Hide(generation);
        }
        if !self.ready
            && self
                .opened_at
                .is_some_and(|opened| now.saturating_duration_since(opened) >= UNREADY_TIMEOUT)
        {
            let generation = self.close();
            self.watchdog_active = false;
            return WatchdogAction::Hide(generation);
        }
        if let (Some((cx, cy)), Some(sb)) = (cursor, selector_bounds) {
            let in_selector = sb.contains_with_margin(cx, cy, POINTER_MARGIN);
            if in_selector {
                self.cursor_left_at = None;
                let moved = match self.last_cursor {
                    None => true,
                    Some((px, py)) => {
                        (cx - px).abs() >= POINTER_MOVE_EPSILON
                            || (cy - py).abs() >= POINTER_MOVE_EPSILON
                    }
                };
                self.last_cursor = Some((cx, cy));
                if moved {
                    self.last_activity_at = Some(now);
                }
                if self
                    .last_activity_at
                    .is_some_and(|at| now.saturating_duration_since(at) >= MAX_HOVER_IDLE)
                {
                    let generation = self.close();
                    self.watchdog_active = false;
                    return WatchdogAction::Hide(generation);
                }
                return WatchdogAction::Continue;
            }
            self.last_cursor = Some((cx, cy));
            let in_timer =
                timer_bounds.is_some_and(|tb| tb.contains_with_margin(cx, cy, POINTER_MARGIN));
            if self.hovered || !in_timer {
                // Reconcile a dropped mouseleave event when the pointer has moved
                // outside the selector (or away from both timer and selector).
                self.hovered = false;
                let left_at = *self.cursor_left_at.get_or_insert(now);
                let deadline = left_at + LEAVE_GRACE;
                self.hide_after = Some(
                    self.hide_after
                        .map_or(deadline, |existing| existing.min(deadline)),
                );
            }
        } else if self.hovered
            && self
                .last_activity_at
                .is_some_and(|at| now.saturating_duration_since(at) >= MAX_HOVER_IDLE)
        {
            let generation = self.close();
            self.watchdog_active = false;
            return WatchdogAction::Hide(generation);
        }
        if !self.hovered && self.hide_after.is_some_and(|deadline| now >= deadline) {
            let generation = self.close();
            self.watchdog_active = false;
            return WatchdogAction::Hide(generation);
        }
        WatchdogAction::Continue
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_bounds() -> (Bounds, Bounds) {
        let timer = Bounds::from_rect(1200, 200, 172, 542);
        let selector = Bounds::from_rect(1078, 320, 112, 302);
        (timer, selector)
    }

    #[test]
    fn open_gives_grace_to_reach_selector_and_auto_hides_if_unentered() {
        let (timer, selector) = sample_bounds();
        let t0 = Instant::now();
        let mut state = SelectorState::default();
        let (_, spawn) = state.open(t0);
        assert!(spawn);
        state.mark_ready(t0);

        // Pointer stays on timer ring during open grace.
        assert_eq!(
            state.poll(
                t0 + Duration::from_millis(1200),
                Some((1280., 350.)),
                Some(selector),
                Some(timer),
                false,
            ),
            WatchdogAction::Continue
        );
        // After OPEN_GRACE without entering selector, it auto-hides.
        let action = state.poll(
            t0 + OPEN_GRACE,
            Some((1280., 350.)),
            Some(selector),
            Some(timer),
            false,
        );
        assert!(matches!(action, WatchdogAction::Hide(_)));
        assert!(!state.is_visible());
    }

    #[test]
    fn dropped_mouseleave_recovers_once_cursor_moves_outside_selector() {
        let (timer, selector) = sample_bounds();
        let t0 = Instant::now();
        let mut state = SelectorState::default();
        state.open(t0);
        state.mark_ready(t0);
        state.pointer_enter(t0 + Duration::from_millis(200));

        // Cursor is inside selector: stays open while user picks a preset.
        assert_eq!(
            state.poll(
                t0 + Duration::from_millis(1000),
                Some((1120., 400.)),
                Some(selector),
                Some(timer),
                false,
            ),
            WatchdogAction::Continue
        );

        // Cursor moves into another app window, but macOS WKWebView drops mouseleave.
        let left_at = t0 + Duration::from_millis(1500);
        assert_eq!(
            state.poll(
                left_at,
                Some((400., 300.)),
                Some(selector),
                Some(timer),
                false,
            ),
            WatchdogAction::Continue
        );
        // After LEAVE_GRACE outside selector, watchdog hides it cleanly.
        let action = state.poll(
            left_at + LEAVE_GRACE,
            Some((400., 300.)),
            Some(selector),
            Some(timer),
            false,
        );
        assert!(matches!(action, WatchdogAction::Hide(_)));
        assert!(!state.is_visible());
    }

    #[test]
    fn motionless_parked_hover_still_expires_after_max_idle() {
        let (timer, selector) = sample_bounds();
        let t0 = Instant::now();
        let mut state = SelectorState::default();
        state.open(t0);
        state.mark_ready(t0);
        state.pointer_enter(t0 + Duration::from_millis(100));

        // Initial cursor position inside selector.
        assert_eq!(
            state.poll(
                t0 + Duration::from_millis(300),
                Some((1120., 400.)),
                Some(selector),
                Some(timer),
                false,
            ),
            WatchdogAction::Continue
        );
        // Moving cursor inside selector keeps it open.
        assert_eq!(
            state.poll(
                t0 + Duration::from_secs(6),
                Some((1120., 460.)),
                Some(selector),
                Some(timer),
                false,
            ),
            WatchdogAction::Continue
        );
        // Leaving cursor completely motionless for MAX_HOVER_IDLE auto-hides it.
        let action = state.poll(
            t0 + Duration::from_secs(6) + MAX_HOVER_IDLE,
            Some((1120., 460.)),
            Some(selector),
            Some(timer),
            false,
        );
        assert!(matches!(action, WatchdogAction::Hide(_)));
    }

    #[test]
    fn unready_webview_auto_hides_even_if_cursor_is_over_window() {
        let (timer, selector) = sample_bounds();
        let t0 = Instant::now();
        let mut state = SelectorState::default();
        state.mark_window_created();
        state.open(t0);

        // WebView never calls selector-ready (e.g. initial IPC failure).
        let action = state.poll(
            t0 + UNREADY_TIMEOUT,
            Some((1120., 400.)),
            Some(selector),
            Some(timer),
            false,
        );
        assert!(matches!(action, WatchdogAction::Hide(_)));
        assert!(!state.is_visible());
    }

    #[test]
    fn stale_hide_generation_cannot_hide_reopened_selector() {
        let t0 = Instant::now();
        let mut state = SelectorState::default();
        state.open(t0);
        let closed_gen = state.close();
        assert!(state.should_hide_window_for(closed_gen));

        // Reopen before main-thread hide executes.
        let (reopen_gen, _) = state.open(t0 + Duration::from_millis(10));
        assert_ne!(closed_gen, reopen_gen);
        assert!(!state.should_hide_window_for(closed_gen));
        assert!(state.is_visible());
    }

    #[test]
    fn rapid_open_close_cycles_reset_hover_and_avoid_duplicate_watchdogs() {
        let (timer, selector) = sample_bounds();
        let t0 = Instant::now();
        let mut state = SelectorState::default();
        state.mark_ready(t0);

        for i in 0..35u64 {
            let now = t0 + Duration::from_millis(i * 50);
            let (_, spawn) = state.open(now);
            // First iteration spawns the watchdog; while still active without
            // poll stopping it, subsequent opens do not spawn duplicates.
            assert_eq!(spawn, i == 0);
            state.pointer_enter(now + Duration::from_millis(10));
            state.close();
            assert!(!state.is_visible());
        }

        // After closing from a hovered state, the next open starts unhovered
        // and still auto-hides cleanly if the user never re-enters selector.
        let reopen = t0 + Duration::from_secs(5);
        state.open(reopen);
        let action = state.poll(
            reopen + OPEN_GRACE,
            Some((1280., 350.)),
            Some(selector),
            Some(timer),
            false,
        );
        assert!(matches!(action, WatchdogAction::Hide(_)));
    }

    #[test]
    fn screen_lock_closes_selector_immediately() {
        let (timer, selector) = sample_bounds();
        let t0 = Instant::now();
        let mut state = SelectorState::default();
        state.open(t0);
        state.mark_ready(t0);
        state.pointer_enter(t0 + Duration::from_millis(50));

        let action = state.poll(
            t0 + Duration::from_millis(100),
            Some((1120., 400.)),
            Some(selector),
            Some(timer),
            true,
        );
        assert!(matches!(action, WatchdogAction::Hide(_)));
    }

    #[test]
    fn positioning_places_selector_adjacent_to_timer_without_overlap() {
        let area = WorkArea {
            left: 0,
            top: 0,
            width: 1440,
            height: 900,
        };
        // Default right-edge timer: selector goes to the left with a 10px gap.
        let (x, y) = selector_position(1240, 180, 172, 542, 1.0, Some(area));
        assert_eq!(x, 1240 - 112 - 10);
        assert!(x + 112 <= 1240);
        assert_eq!(y, 180 + (542 - 302) / 2);

        // Left-edge timer: selector flips to the right without overlapping timer.
        let (x_right, _) = selector_position(0, 180, 172, 542, 1.0, Some(area));
        assert_eq!(x_right, 172 + 10);
        assert!(x_right >= 172);

        // HiDPI 2x scale clamps within work area vertically and horizontally.
        let hidpi = WorkArea {
            left: 0,
            top: 0,
            width: 2880,
            height: 1800,
        };
        let (hx, hy) = selector_position(2500, 1600, 344, 1084, 2.0, Some(hidpi));
        assert_eq!(hx, 2500 - 224 - 20);
        assert_eq!(hy, 1800 - 604);
    }

    #[test]
    fn unavailable_cursor_position_still_expires_hovered_selector() {
        let t0 = Instant::now();
        let mut state = SelectorState::default();
        state.open(t0);
        state.mark_ready(t0);
        state.pointer_enter(t0 + Duration::from_millis(50));

        assert_eq!(
            state.poll(t0 + Duration::from_secs(5), None, None, None, false),
            WatchdogAction::Continue
        );
        let action = state.poll(
            t0 + Duration::from_millis(50) + MAX_HOVER_IDLE,
            None,
            None,
            None,
            false,
        );
        assert!(matches!(action, WatchdogAction::Hide(_)));
        assert!(!state.is_visible());
    }

    #[test]
    fn stale_pointer_events_after_close_are_ignored() {
        let t0 = Instant::now();
        let mut state = SelectorState::default();
        state.open(t0);
        state.mark_ready(t0);
        state.close();
        state.pointer_enter(t0 + Duration::from_millis(20));
        state.pointer_leave(t0 + Duration::from_millis(40));
        assert!(!state.is_visible());
        assert_eq!(
            state.poll(t0 + Duration::from_millis(60), None, None, None, false),
            WatchdogAction::Stop
        );
    }
}
