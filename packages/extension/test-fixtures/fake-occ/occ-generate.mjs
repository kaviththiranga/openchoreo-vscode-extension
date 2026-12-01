#!/usr/bin/env node
// Stands in for `occ componentrelease|releasebinding generate --mode file-system` in unit tests:
// prints what it would write, in occ's format, plus the arguments and the namespace of its context.
import * as fs from 'fs';
import * as path from 'path';
const args = process.argv.slice(2);
const config = fs.readFileSync(path.join(process.env.HOME, '.openchoreo', 'config'), 'utf8');
const namespace = /namespace: (\S+)/.exec(config)?.[1];
process.stdout.write(`ARGS ${args.join(' ')}\nNAMESPACE ${namespace}\n`);
if (process.env.FAKE_OCC_NOTHING) {
  process.stdout.write('Error: component type "deployment/service" not found\nSummary: 0 generated, 1 failed\n');
  process.exit(1);
}
const kind = args[0] === 'releasebinding' ? 'release-bindings' : 'releases';
process.stdout.write(`${args[0] === 'releasebinding' ? 'Created' : 'Generated'}: namespaces/${namespace}/projects/shop/components/api/${kind}/api-1.yaml\nSummary: 1 generated\n`);
