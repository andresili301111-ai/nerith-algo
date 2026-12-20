# Cloud Autopilot context accounting

The optimizer resolves each tool result's `tool_call_id` to the originating
assistant function call. Unknown or ambiguous IDs are deliberately excluded.

- Generic duplicate results are compacted only when they came from the same
  known tool and have equivalent canonical JSON (or identical text).
- File-body deduplication applies only to `read_file` and `read_files`,
  matching the exact path and SHA-256 of the file body.
- Check-log compaction applies only to `run_check`. Failed-run logs are always
  retained. Only an earlier successful log can be compacted when a later
  successful run of the same check remains in the request.
- The original conversation and durable checkpoint are never mutated.
- Request diagnostics store sizes only; they do not store prompt contents,
  reasoning text, tool arguments, or secrets.
- Provider cached-token counts are recorded only when explicitly reported by
  the provider.

The offline benchmark, when used, is synthetic. A bytes/3 token estimate is
not provider billing. Actual Neurons savings must be measured from provider
usage on comparable runs with the same model and task set.
