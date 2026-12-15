const args = process.argv.slice(2);
if (args.length !== 1 || args[0] !== "--accept") {
  console.log(JSON.stringify({ state: "off", scope: "loopback only, one synthetic public trace, temporary copy up to 2 KiB",
    usage: "npm run storage:trial -- --accept" }));
  if (args.length) process.exitCode = 2;
} else {
  try {
    const { runTrial } = await import("./run.js");
    console.log(JSON.stringify(await runTrial()));
  } catch {
    console.log(JSON.stringify({ state: "incomplete", confirmed: false }));
    process.exitCode = 1;
  }
}
