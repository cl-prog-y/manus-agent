const w = require("/mnt/d/freebuff-projects/warp.js");
w.installWarp()
  .then(r => { console.log("RESULT", JSON.stringify(r)); process.exit(0); })
  .catch(e => { console.error("ERROR", e.name, e.message); if(e.stack) console.error(e.stack); if(e.cause) console.error("CAUSE", e.cause); process.exit(1); });
