const TIMER_WINDOWS: [&str; 3] = ["timer", "selector", "history"];
pub const FOCUS_BREAK_PREFIX: &str = "focus-break-";

pub fn focus_break_window_id(label: &str) -> Option<u64> {
    let (id, index) = label.strip_prefix(FOCUS_BREAK_PREFIX)?.split_once('-')?;
    index.parse::<usize>().ok()?;
    id.parse().ok()
}

pub fn overlay_is_topmost(label: &str, pin_timer: bool) -> bool {
    label == "notification"
        || focus_break_window_id(label).is_some()
        || (pin_timer && TIMER_WINDOWS.contains(&label))
}

pub fn apply_timer_levels<E>(
    pin_timer: bool,
    mut set_level: impl FnMut(&'static str, bool) -> Result<(), E>,
) -> Result<(), E> {
    for label in TIMER_WINDOWS {
        set_level(label, overlay_is_topmost(label, pin_timer))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn different_monitors_on_the_same_break_share_one_release_id() {
        assert_eq!(focus_break_window_id("focus-break-8-0"), Some(8));
        assert_eq!(focus_break_window_id("focus-break-8-1"), Some(8));
        assert_ne!(focus_break_window_id("focus-break-9-0"), Some(8));
        assert_eq!(focus_break_window_id("focus-break-8-invalid"), None);
    }

    #[test]
    fn only_timer_and_its_popups_follow_the_switch() {
        for on in [false, true] {
            let mut updated = Vec::new();
            apply_timer_levels(on, |label, level| {
                updated.push((label, level));
                Ok::<_, ()>(())
            })
            .unwrap();
            assert_eq!(updated, [("timer", on), ("selector", on), ("history", on)]);
            assert!(overlay_is_topmost("notification", on));
            assert!(overlay_is_topmost("focus-break-3-1", on));
            assert!(!overlay_is_topmost("focus-break-wrong", on));
            assert!(!overlay_is_topmost("settings", on));
        }
    }
}
