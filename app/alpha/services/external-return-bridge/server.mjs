import { createExternalReturnServer } from "./bridge.mjs";

const port = Math.max(1, Number(process.env.PORT || 8080) || 8080);
// A player adds the address it played, which can be long once it is encoded.
const server = createExternalReturnServer({ maxHeaderSize: 40_000 });

server.listen(port, "0.0.0.0", () => {
  console.log(`External return bridge listening on ${port}`);
});
