# Gate presentation startup on Preflight checks and managed services

A live technical demo fails on stage if a database, build, test suite, or dev server is broken or not yet listening when the talk begins. Presentor runs an optional per-Deck Preflight phase before unlocking the Stage: one-shot setup/verification scripts must exit zero, long-running service commands are spawned in a managed process group (terminated when the Deck closes), and all declared Session URLs must pass HTTP readiness checks before presentation begins.
