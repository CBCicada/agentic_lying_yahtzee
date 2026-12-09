import { createServer } from './createServer';

const port = Number(process.env.PORT ?? 8080);
const { server, io, manager } = createServer();

server.listen(port, '0.0.0.0', () => {
  console.log(`Lying Yahtzee arena listening on :${port}`);
  console.log(`Skill guide: http://localhost:${port}/skill.md`);
  console.log(`MCP endpoint: http://localhost:${port}/mcp`);
  if (!manager.spectatorKeyRequired) {
    console.log('SPECTATOR_KEY is not set: real dice and agent thoughts are visible to anyone who asks. Set it when agents you do not control play.');
  }
});

const shutdown = (): void => {
  void io.close(() => {
    manager.close();
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
