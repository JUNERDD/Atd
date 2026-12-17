import { definePlugin } from '@atd/app-kit/plugin';

/**
 * The plugin's runtime. `plugin.json` names the built file, `runtime/index.mjs`, as
 * `best.atd.runtime.entry`, and the service starts it when something of the plugin needs it.
 * Every function here must be declared in `plugin.json`: `sayHello` serves the `say-hello`
 * command (`handler: { kind: 'runtime', fn: 'sayHello' }`). Direct commands have no result card.
 * This one reports through a notification that
 * `permissions.capabilities` declares with its purpose.
 */
export default definePlugin({
  commands: {
    async sayHello(input, atd) {
      const count = Number(atd.storage.kv.get('greetings') ?? 0) + 1;
      atd.storage.kv.set('greetings', count);
      const name = input.text.trim() || 'there';
      await atd.notifications.show({
        title: `Hello, ${name}!`,
        body: count === 1 ? 'This is the first greeting.' : `Greeting number ${count}.`,
      });
    },
  },
});
