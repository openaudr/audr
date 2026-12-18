/**
 * Deliver one AUDR record through the OpenMeter sink and print the CloudEvent it became. A
 * stand-in `fetch` answers for OpenMeter's events endpoint, so the example runs without
 * network access or credentials. Remove `fetch` to deliver to OpenMeter Cloud or a
 * self-hosted OpenMeter instance with an API key.
 *
 *   node examples/deliver.ts
 */
import { Client, createRecord } from '@openaudr/audr';
import { OpenMeterSink } from '@openaudr/audr-sink-openmeter';

const openmeter: typeof fetch = (_input, init) => {
  const events = JSON.parse(init?.body as string) as unknown[];
  console.log(JSON.stringify(events[0], null, 2));
  return Promise.resolve(new Response(null, { status: 204 }));
};

const record = createRecord({
  resource: {
    provider: 'anthropic',
    type: 'model',
    name: 'claude-sonnet-5',
    operation: 'generation',
    modality: 'text',
  },
  usage: { llm: { input_tokens: 1200, output_tokens: 340, requests: 1 } },
  run: { run_id: '01J8ZQ8Y2K3M4N5P6Q7R8S9T0V', span_id: 'turn-3', run_type: 'agent_run' },
  attribution: {
    environment: 'production',
    account_id: 'acct_42',
    subscription_id: 'sub_42',
    feature_id: 'support-chat',
    labels: { region: 'eu' },
  },
});

const sink = new OpenMeterSink({
  apiKey: 'openmeter_test_key',
  eventType: 'audr.record',
  fetch: openmeter,
});
const client = new Client(sink, {
  emitter: { component: 'harness', name: 'my-harness', version: '1.4.0' },
});
const result = client.record(record);
if (!result.queued) throw new Error(`record rejected: ${JSON.stringify(result.issues)}`);

await client.shutdown(); // drains the queue, then closes the sink
console.log(client.stats);
