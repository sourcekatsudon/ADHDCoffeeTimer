//! A locally stored, privacy-preserving record of actual timer running time.
//! No application titles, URLs, key presses, or other user activity are stored.
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub const SLOT_SECONDS: i64 = 15 * 60;
// Small UI snapshots cover the 3-day mini bar and 7-day popup across timezones and DST.
pub const DISPLAY_WINDOW_SECONDS: i64 = 8 * 24 * 60 * 60;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct WorkHistory {
    /// Unix epoch, floored to a 15-minute boundary -> measured running seconds.
    /// Retained locally without age-based auto-deletion so offline history is never lost.
    slots: BTreeMap<i64, f64>,
    /// Explicitly cleared local slots must not light up again during an active cycle.
    removed: BTreeSet<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryCell {
    pub start: i64,
    pub seconds: f64,
}

impl WorkHistory {
    fn valid_cells_from(&self, oldest: i64, now: i64) -> Vec<HistoryCell> {
        let lower = oldest.max(0);
        let upper = now.saturating_add(SLOT_SECONDS);
        self.slots
            .iter()
            .filter(|(start, seconds)| {
                **start >= lower
                    && **start <= upper
                    && start.rem_euclid(SLOT_SECONDS) == 0
                    && **seconds > 0.0
                    && seconds.is_finite()
                    && !self.removed.contains(start)
            })
            .map(|(start, seconds)| HistoryCell {
                start: *start,
                seconds: seconds.min(SLOT_SECONDS as f64),
            })
            .collect()
    }

    /// Small display window for the timer capsule (3 days) and popup (7 days).
    pub fn visible(&self, now: i64) -> Vec<HistoryCell> {
        self.valid_cells_from(now.saturating_sub(DISPLAY_WINDOW_SECONDS), now)
    }

    /// All locally retained valid measurements without an age cutoff, so long
    /// offline history can be uploaded in chunks when reconnecting.
    pub fn all_cells(&self, now: i64) -> Vec<HistoryCell> {
        self.valid_cells_from(0, now)
    }

    pub fn record(&mut self, ended_at: f64, elapsed: f64) -> Option<i64> {
        if !ended_at.is_finite()
            || !elapsed.is_finite()
            || !(0.0..=5.0).contains(&elapsed)
            || elapsed == 0.0
        {
            return None;
        }
        // Distribute real counted time across the 15-minute boundary.
        let mut cursor = ended_at - elapsed;
        let mut last_slot = None;
        while cursor < ended_at - 1e-8 {
            let slot = (cursor.floor() as i64).div_euclid(SLOT_SECONDS) * SLOT_SECONDS;
            let next = (slot + SLOT_SECONDS) as f64;
            let until = ended_at.min(next);
            let secs = until - cursor;
            if secs <= 0.0 {
                break;
            }
            last_slot = Some(slot);
            if slot >= 0 && !self.removed.contains(&slot) {
                let entry = self.slots.entry(slot).or_default();
                *entry = (*entry + secs).min(SLOT_SECONDS as f64);
            }
            cursor = until;
        }
        last_slot
    }

    /// A completion can arrive on a later scheduler tick with no counted
    /// seconds in that exact tick. Find a still-recorded, recent active slot.
    pub fn recent_slot(&self, now: i64) -> Option<i64> {
        self.visible(now)
            .into_iter()
            .filter(|cell| cell.start <= now && cell.start + SLOT_SECONDS >= now - SLOT_SECONDS)
            .map(|cell| cell.start)
            .max()
    }

    pub fn contains_slot(&self, start: i64) -> bool {
        self.slots
            .get(&start)
            .is_some_and(|seconds| seconds.is_finite() && *seconds > 0.0)
            && !self.removed.contains(&start)
    }

    /// Explicit local-only clear for one visible 15-minute slot.
    /// Does not prune other slots and does not propagate as a cloud deletion.
    pub fn clear(&mut self, start: i64, now: i64) -> Result<(), String> {
        if start.rem_euclid(SLOT_SECONDS) != 0
            || start < 0
            || start < now.saturating_sub(DISPLAY_WINDOW_SECONDS)
            || start > now.saturating_add(SLOT_SECONDS)
        {
            return Err("errorHistorySlot".into());
        }
        self.slots.remove(&start);
        self.removed.insert(start);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crossing_a_quarter_hour_allocates_each_real_second_once() {
        let mut history = WorkHistory::default();
        let slot = history.record(901.0, 3.0);
        assert_eq!(slot, Some(900));
        assert_eq!(history.slots.get(&0), Some(&2.0));
        assert_eq!(history.slots.get(&900), Some(&1.0));
        assert!((history.visible(901).iter().map(|s| s.seconds).sum::<f64>() - 3.).abs() < 1e-8);
    }

    #[test]
    fn clearing_a_running_slot_remains_cleared_and_survives_json_roundtrip() {
        let mut h = WorkHistory::default();
        h.record(1000.0, 2.0);
        h.clear(900, 1000).unwrap();
        let mut reloaded: WorkHistory =
            serde_json::from_str(&serde_json::to_string(&h).unwrap()).unwrap();
        reloaded.record(1001.0, 1.0);
        assert!(reloaded.visible(1001).is_empty());
        assert!(reloaded.all_cells(1001).is_empty());
    }

    #[test]
    fn invalid_slots_or_scheduler_gaps_are_not_recorded() {
        let mut h = WorkHistory::default();
        assert!(h.record(1000.0, 120.0).is_none());
        assert!(h.clear(901, 1000).is_err());
        assert!(h.visible(1000).is_empty());
    }

    #[test]
    fn display_window_is_separated_from_long_term_local_retention() {
        let mut h = WorkHistory::default();
        h.record(1_000_000.0, 1.0);
        assert!(h.contains_slot(999_900));

        // After 30 days, the small 8-day display window hides the old slot,
        // while local storage and full sync export retain it intact.
        let after_thirty_days = 1_000_000 + 30 * 24 * 60 * 60;
        assert!(h.visible(after_thirty_days).is_empty());
        assert!(h
            .all_cells(after_thirty_days)
            .iter()
            .any(|cell| cell.start == 999_900));
        assert_eq!(h.recent_slot(after_thirty_days), None);

        // Normal recording 33 and 180 days later must NEVER auto-delete older slots.
        let after_33_days = 1_000_000 + 33 * 24 * 60 * 60;
        h.record(after_33_days as f64, 1.0);
        assert!(h.contains_slot(999_900));

        let after_180_days = 1_000_000 + 180 * 24 * 60 * 60;
        h.record(after_180_days as f64, 2.0);
        assert!(h.contains_slot(999_900));
        let exported = h.all_cells(after_180_days);
        assert_eq!(exported.len(), 3);
        assert_eq!(exported[0].start, 999_900);
        assert_eq!(h.visible(after_180_days).len(), 1);
    }

    #[test]
    fn a_cleared_cell_is_never_selected_for_completion_reward() {
        let mut h = WorkHistory::default();
        h.record(2_000.0, 1.0);
        assert_eq!(h.recent_slot(2_000), Some(1_800));
        h.clear(1_800, 2_000).unwrap();
        assert_eq!(h.recent_slot(2_000), None);
        assert!(!h.contains_slot(1_800));
    }

    #[test]
    fn caps_at_15_minutes_and_retains_old_entries_without_pruning() {
        let mut h = WorkHistory::default();
        for second in 1..=1000 {
            h.record(second as f64, 1.);
        }
        assert_eq!(h.slots.get(&0), Some(&900.));
        let later = 45 * 24 * 60 * 60 + 2000;
        h.record(later as f64, 1.);
        assert_eq!(h.slots.get(&0), Some(&900.));
        assert_eq!(
            h.all_cells(later).first().map(|c| (c.start, c.seconds)),
            Some((0, 900.0))
        );
        assert!(!h.visible(later).iter().any(|c| c.start == 0));
    }

    #[test]
    fn legacy_state_json_stays_compatible_and_explicit_clear_only_removes_target_slot() {
        let legacy_json = r#"{"slots":{"999900":420.5,"1700000100":300.0,"1700001000":600.0},"removed":[999000]}"#;
        let mut h: WorkHistory = serde_json::from_str(legacy_json).unwrap();
        let now = 1_700_001_200;
        assert!(h.contains_slot(999_900));
        assert!(h.contains_slot(1_700_000_100));
        assert!(h.contains_slot(1_700_001_000));

        // Explicit local clear removes only the selected recent slot and preserves old and sibling slots.
        h.clear(1_700_001_000, now).unwrap();
        assert!(!h.contains_slot(1_700_001_000));
        assert!(h.contains_slot(999_900));
        assert!(h.contains_slot(1_700_000_100));
        let exported = h.all_cells(now);
        assert_eq!(exported.len(), 2);
        assert_eq!(exported[0].start, 999_900);
        assert_eq!(exported[1].start, 1_700_000_100);
    }
}
