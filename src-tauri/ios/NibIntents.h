// Bridging header for the app target: the Rust core's functions that Shortcuts use
// (src-tauri/src/ios_intents.rs).

/// Runs one JSON request; the JSON reply is freed with nib_intent_free.
char *nib_intent(const char *request);
void nib_intent_free(char *reply);
