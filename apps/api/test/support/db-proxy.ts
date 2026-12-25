/**
 * A TCP proxy in front of the test database, so a test can cut it at an exact point of a transaction: refuse everything (`cut`), drop the
 * connection just before a given statement is sent (`cutBefore`), or deliver a COMMIT and lose its answer (`loseCommitAfter`).
 */
import net from "node:net";

export async function dbProxy(databaseUrl: string) {
  const target = new URL(databaseUrl);
  const sockets = new Set<net.Socket>();
  let down = false;
  let before: string | null = null;
  let armed: string | null = null;
  let seen = false;
  const hits = { cut: 0, lostCommit: 0 };

  const cut = () => {
    down = true;
    for (const s of sockets) s.destroy();
    sockets.clear();
  };

  const server = net.createServer((client) => {
    if (down) return void client.destroy();
    const upstream = net.connect(Number(target.port), target.hostname);
    sockets.add(client).add(upstream);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.on("data", (chunk: Buffer) => {
      if (before !== null && chunk.includes(before)) {
        before = null;
        hits.cut++;
        return cut();
      }
      if (armed !== null && chunk.includes(armed)) seen = true;
      if (seen && chunk.includes("COMMIT")) {
        armed = null;
        seen = false;
        hits.lostCommit++;
        down = true;
        sockets.delete(upstream);
        upstream.removeAllListeners("data");
        upstream.once("data", () => upstream.destroy()); // the server has answered: the commit is done
        upstream.write(chunk);
        client.destroy();
        return;
      }
      upstream.write(chunk);
    });
    upstream.on("data", (chunk) => void (client.destroyed || client.write(chunk)));
    client.on("close", () => void (sockets.has(upstream) && upstream.destroy()));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));

  const url = new URL(databaseUrl);
  url.hostname = "127.0.0.1";
  url.port = String((server.address() as net.AddressInfo).port);
  url.searchParams.set("connect_timeout", "2");
  url.searchParams.set("pool_timeout", "3");

  return {
    url: url.toString(),
    hits,
    cut,
    cutBefore: (statement: string) => void (before = statement),
    loseCommitAfter: (statement: string) => void (armed = statement),
    restore: () => void (down = false),
    close: () => {
      cut();
      return new Promise<void>((done) => server.close(() => done()));
    },
  };
}
