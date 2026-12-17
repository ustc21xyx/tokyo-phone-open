import { initializeWorker, updateProviders } from './runtime.js';

process.once('message', async (initial) => {
  try {
    if (initial?.type !== 'initialize') throw new Error('Missing worker initialization');
    initializeWorker(initial);
    process.on('message', message => {
      if (message?.type === 'providers') {
        updateProviders(message.providers);
        process.send?.({ type: 'providers-applied', id: message.id });
      }
    });
    await import('./server.js');
  } catch (error) {
    // Deliberately omit payloads and individual account configuration.
    process.send?.({ type: 'failed', name: error.name });
    process.exitCode = 1;
    process.disconnect?.();
  }
});
