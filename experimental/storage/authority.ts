// This short-lived relay can only be started over a local parent IPC channel.
// The channel carries registration and status only. Object bytes travel via HTTP.
import { startRelay } from "./relay.js";

if (!process.send) throw new Error("LOCAL_TRIAL_ONLY");
process.once("message", async (key: string) => {
  const relay = await startRelay(key);
  const stop = () => void relay.close();
  if (!process.connected) return stop();
  process.once("disconnect", stop);
  process.on("message", message => {
    if (message === "status") process.send!(relay.status());
  });
  process.send!(relay.invite);
});
