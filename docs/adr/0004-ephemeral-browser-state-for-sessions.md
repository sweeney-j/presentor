# Use ephemeral browser storage for Target App Sessions

Persisting browser cookies and `localStorage` across runs makes rehearsals leaky: leftover client state from a dry run can mask missing seed data or cause a live presentation to behave differently than rehearsed. Sessions therefore run in clean, in-memory browser partitions on every launch; deterministic demo state belongs in the Target App's database and Preflight scripts rather than cached browser storage.
