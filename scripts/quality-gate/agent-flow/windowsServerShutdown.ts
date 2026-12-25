// Loaded only by the Windows quality gate in its own Bun child.
process.on('message', message => {
  if (message === 'stop-owned-server') process.emit('SIGTERM', 'SIGTERM')
})
