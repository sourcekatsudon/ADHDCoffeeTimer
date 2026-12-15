pub const DELAY_MS: u64 = 15_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Plan {
    pub id: u64,
    pub start_ms: u64,
    pub end_ms: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Pending,
    Active,
    Expired,
}

impl Plan {
    pub fn phase(self, now_ms: u64) -> Phase {
        if now_ms < self.start_ms {
            Phase::Pending
        } else if now_ms < self.end_ms {
            Phase::Active
        } else {
            Phase::Expired
        }
    }
}

#[derive(Default)]
pub struct FocusBreak {
    generation: u64,
    plan: Option<Plan>,
    released_ms: Option<u64>,
    shown: bool,
}

impl FocusBreak {
    pub fn plan(&self) -> Option<Plan> {
        self.plan
    }

    pub fn schedule(&mut self, now_ms: u64, minutes: u32) -> Option<Plan> {
        if self.plan.is_some() {
            return None;
        }
        self.generation += 1;
        let start_ms = now_ms + DELAY_MS;
        let plan = Plan {
            id: self.generation,
            start_ms,
            end_ms: start_ms + u64::from(minutes) * 60_000,
        };
        self.plan = Some(plan);
        self.shown = false;
        Some(plan)
    }

    pub fn mark_shown(&mut self, id: u64, now_ms: u64) -> bool {
        if !self
            .plan
            .is_some_and(|p| p.id == id && p.phase(now_ms) == Phase::Active)
        {
            return false;
        }
        self.shown = true;
        true
    }

    /// Secondary expiry on the independent 1 Hz engine loop. A stuck window
    /// initialization must not leave the next focus cycle waiting indefinitely.
    pub fn watchdog_due(&self, now_ms: u64) -> bool {
        self.plan.is_some_and(|p| {
            p.phase(now_ms) == Phase::Expired || (!self.shown && now_ms > p.start_ms + 1_000)
        })
    }

    pub fn finish(&mut self, id: u64, now_ms: u64) -> bool {
        if !self.plan.is_some_and(|p| p.id == id) {
            return false;
        }
        self.plan = None;
        self.released_ms = Some(now_ms);
        true
    }

    pub fn explicit_resume(&mut self) {
        self.released_ms = None;
    }

    /// The input that closed the overlay also changes the system idle clock.
    /// Require a new event strictly after release, not just a low idle value.
    pub fn accepts_input(&mut self, now_ms: u64, idle: Option<f64>) -> bool {
        let Some(released_ms) = self.released_ms else {
            return true;
        };
        if idle.is_some_and(|s| {
            s.is_finite()
                && s >= 0.
                && now_ms.saturating_sub(released_ms) as f64 > (s * 1_000.).round()
        }) {
            self.released_ms = None;
            true
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delay_is_exact_and_duplicate_schedule_does_not_move_it() {
        let mut breaks = FocusBreak::default();
        let plan = breaks.schedule(10_000, 1).unwrap();
        assert_eq!(plan.start_ms, 25_000);
        assert_eq!(plan.end_ms, 85_000);
        assert_eq!(breaks.schedule(10_500, 3), None);
        assert_eq!(plan.phase(24_999), Phase::Pending);
        assert_eq!(plan.phase(25_000), Phase::Active);
        assert_eq!(plan.phase(84_999), Phase::Active);
        assert_eq!(plan.phase(85_000), Phase::Expired);
    }

    #[test]
    fn old_cancel_cannot_touch_a_later_break() {
        let mut breaks = FocusBreak::default();
        let first = breaks.schedule(0, 1).unwrap();
        assert!(breaks.finish(first.id, 10_000));
        let second = breaks.schedule(120_000, 2).unwrap();
        assert_ne!(first.id, second.id);
        assert_eq!(second.end_ms - second.start_ms, 120_000);
        assert!(!breaks.finish(first.id, 140_000));
        assert_eq!(breaks.plan(), Some(second));
    }

    #[test]
    fn watchdog_releases_an_unshown_or_expired_plan() {
        let mut breaks = FocusBreak::default();
        let never_shown = breaks.schedule(0, 1).unwrap();
        assert!(!breaks.watchdog_due(never_shown.start_ms));
        assert!(breaks.watchdog_due(never_shown.start_ms + 1_001));
        assert!(breaks.finish(never_shown.id, 20_000));

        let shown = breaks.schedule(25_000, 1).unwrap();
        assert!(!breaks.mark_shown(shown.id, shown.start_ms - 1));
        assert!(!breaks.mark_shown(never_shown.id, shown.start_ms));
        assert!(breaks.mark_shown(shown.id, shown.start_ms));
        assert!(!breaks.watchdog_due(shown.end_ms - 1));
        assert!(breaks.watchdog_due(shown.end_ms));
    }

    #[test]
    fn cancel_input_does_not_rearm_the_focus_timer() {
        let mut breaks = FocusBreak::default();
        let plan = breaks.schedule(0, 1).unwrap();
        assert!(breaks.finish(plan.id, 20_000));
        assert!(!breaks.accepts_input(20_000, Some(0.0)));
        assert!(!breaks.accepts_input(21_000, Some(1.0)));
        assert!(!breaks.accepts_input(21_000, None));
        assert!(breaks.accepts_input(21_000, Some(0.5)));
    }
}
