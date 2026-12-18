use crate::engine::{Checkpoint, Settings};
use crate::history::WorkHistory;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize)]
pub struct Saved {
    pub settings: Settings,
    pub checkpoint: Checkpoint,
    #[serde(default)]
    pub history: WorkHistory,
}

pub fn load(path: &Path) -> Option<Saved> {
    [path.to_path_buf(), path.with_extension("backup")]
        .iter()
        .find_map(|p| {
            let saved: Saved = serde_json::from_slice(&fs::read(p).ok()?).ok()?;
            saved.settings.validate().ok()?;
            Some(saved)
        })
}
pub fn save(path: &PathBuf, saved: &Saved) -> Result<(), String> {
    let write = || -> Result<(), Box<dyn std::error::Error>> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let temp = path.with_extension("tmp");
        let mut f = fs::File::create(&temp)?;
        f.write_all(&serde_json::to_vec_pretty(saved)?)?;
        f.sync_all()?;
        // Keep the most recent valid file if a write is interrupted.
        if fs::read(path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Saved>(&b).ok())
            .is_some()
        {
            fs::copy(path, path.with_extension("backup"))?;
        }
        fs::rename(temp, path)?;
        Ok(())
    };
    write().map_err(|_| "errorSave".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn atomic_roundtrip_and_backup_recovery() {
        let path =
            std::env::temp_dir().join(format!("ambient-storage-{}.json", std::process::id()));
        let data = Saved {
            settings: Settings {
                break_minutes: 4,
                ..Settings::default()
            },
            checkpoint: Checkpoint {
                remaining: 20.,
                manual_paused: true,
                completed: 3,
            },
            history: WorkHistory::default(),
        };
        save(&path, &data).unwrap();
        save(&path, &data).unwrap();
        assert!(load(&path).unwrap().checkpoint.manual_paused);
        assert_eq!(load(&path).unwrap().settings.break_minutes, 4);
        let mut changed = load(&path).unwrap();
        for level in [true, false] {
            changed.settings.always_on_top = level;
            changed.settings.fullscreen_break_enabled = !level;
            save(&path, &changed).unwrap();
            let saved = load(&path).unwrap();
            assert_eq!(saved.settings.always_on_top, level);
            assert_eq!(saved.settings.fullscreen_break_enabled, !level);
            assert_eq!(saved.settings.break_minutes, 4);
            assert!(saved.checkpoint.manual_paused);
        }
        fs::write(&path, b"broken").unwrap();
        assert_eq!(load(&path).unwrap().checkpoint.remaining, 20.);
        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("backup"));
    }

    #[test]
    fn legacy_saved_state_json_deserializes_with_full_history() {
        let legacy = r#"{
            "settings": {"minutes": 25, "defaultMinutes": 25},
            "checkpoint": {"remaining": 1500.0, "manual_paused": false, "completed": 1},
            "history": {"slots": {"999900": 600.0}, "removed": [999000]}
        }"#;
        let saved: Saved = serde_json::from_str(legacy).unwrap();
        saved.settings.validate().unwrap();
        assert!(saved.history.contains_slot(999_900));
        assert!(!saved.history.contains_slot(999_000));
    }
}
