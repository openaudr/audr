// Run by tools/verify-npm-package.mjs in an empty project where the packed package is installed.
import { Client } from '@openaudr/audr';
import { makeRecord } from '@openaudr/audr/testing';
import { OpenMeterSink } from '@openaudr/audr-sink-openmeter';

const requests = [];
const fetch = async (url, init) => {
  requests.push({ url, headers: init.headers, events: JSON.parse(init.body) });
  return new Response(null, { status: 204 });
};
const sink = new OpenMeterSink({
  apiUrl: 'https://openmeter.example.test',
  apiKey: 'test_key',
  eventType: 'audr.record',
  fetch,
});
const client = new Client(sink, { logger: { warn() {}, error() {} } });
const record = makeRecord({
  attribution: { environment: 'test', account_id: 'customer-1', subscription_id: 'sub_1' },
});
if (!client.record(record).queued) throw new Error('record was not queued');
await client.shutdown();
const [request] = requests;
if (request?.url !== 'https://openmeter.example.test/api/v1/events') {
  throw new Error('batch did not reach the events endpoint');
}
if (request.headers.Authorization !== 'Bearer test_key') throw new Error('key was not sent');
if (request.headers['Content-Type'] !== 'application/cloudevents-batch+json;charset=UTF-8') {
  throw new Error('unexpected content type');
}
const [event] = request.events;
if (
  event.specversion !== '1.0' ||
  event.id !== record.record_id ||
  event.type !== 'audr.record' ||
  event.source !== 'audr-testing' ||
  event.subject !== 'customer-1' ||
  event.data.attribution__subscription_id !== 'sub_1'
) {
  throw new Error('record was not encoded');
}
if (client.stats.sent !== 1) throw new Error('record was not delivered');
