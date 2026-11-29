// The plugin works only inside the Steam client UI (see frontend/), so the
// webkit (store / community pages) entry point intentionally does nothing.
// It used to call `Backend.receive_frontend_message`, a leftover from the
// plugin template that the Lua backend does not define, so every store page
// produced a failed IPC call.
export default async function WebkitMain() {}
