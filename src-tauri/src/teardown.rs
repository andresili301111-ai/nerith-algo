use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct TeardownTrackerState {
    jobs: Vec<TrackedTeardown>,
    shutting_down: bool,
}

struct TrackedTeardown {
    handle: std::thread::JoinHandle<()>,
    done: Arc<AtomicBool>,
}

type TeardownJob = Box<dyn FnOnce() + Send + 'static>;

/// Manager-owned detached cleanup jobs. Window destruction must return quickly,
/// but app exit must still be able to join every kill/reap job after the active
/// maps have already been drained by the window listener.
#[derive(Clone, Default)]
pub struct TeardownTracker {
    state: Arc<Mutex<TeardownTrackerState>>,
}

impl TeardownTracker {
    pub fn spawn(&self, job: impl FnOnce() + Send + 'static) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if state.shutting_down {
            drop(state);
            job();
            return;
        }

        let mut finished = Vec::new();
        let mut index = 0;
        while index < state.jobs.len() {
            if state.jobs[index].done.load(Ordering::Acquire) {
                finished.push(state.jobs.swap_remove(index).handle);
            } else {
                index += 1;
            }
        }

        // Hold the tracker lock across spawn + registration. shutdown_and_join
        // cannot observe a gap where the worker exists but its JoinHandle does
        // not, even if the new thread starts immediately.
        let done = Arc::new(AtomicBool::new(false));
        let done_for_worker = done.clone();
        let job_slot = Arc::new(Mutex::new(Some(Box::new(job) as TeardownJob)));
        let slot_for_worker = job_slot.clone();
        let spawn_result = std::thread::Builder::new()
            .name("nerith-teardown".to_string())
            .spawn(move || {
                let job = slot_for_worker
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .take();
                if let Some(job) = job {
                    job();
                }
                done_for_worker.store(true, Ordering::Release);
            });
        if let Ok(handle) = spawn_result {
            state.jobs.push(TrackedTeardown { handle, done });
            drop(state);
        } else {
            // Builder::spawn reports OS thread-creation failure without
            // panicking. The shared slot keeps ownership of the closure so the
            // cleanup can still run synchronously instead of being dropped.
            let job = job_slot
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .take();
            drop(state);
            if let Some(job) = job {
                job();
            }
        }

        for handle in finished {
            let _ = handle.join();
        }
    }

    pub fn shutdown_and_join(&self) {
        let jobs = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            state.shutting_down = true;
            std::mem::take(&mut state.jobs)
        };
        for job in jobs {
            let _ = job.handle.join();
        }
    }

}
