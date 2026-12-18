// Prints the lines in mosquitto.conf for the offline retention period and limits (BE-22).
// Reads RELAY_OFFLINE_TTL_SEC, RELAY_QUEUE_MAX_MESSAGES, RELAY_QUEUE_MAX_BYTES, defaulting when unset (7 days); invalid values exit with an error so the broker does not start.
// Usage (in a shell): RELAY_CONF=$(node scripts/broker-conf.ts), then write it into mosquitto.conf.
import { relayConfLines } from '../src/broker/relay-conf.ts'
import { relayLimitsFrom } from '../src/config.ts'

process.stdout.write(`${relayConfLines(relayLimitsFrom(process.env))}\n`)
