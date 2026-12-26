"""Check the host's pinned npm dependency and native plugin protocol version."""
from argparse import ArgumentParser
from pathlib import Path
import json
import re

parser = ArgumentParser(description=__doc__)
parser.add_argument(
    '--sdk', type=Path,
    help='Check a reviewed SDK checkout instead of the installed npm package',
)
parser.add_argument('--market', type=Path, help='Include the reviewed plugin market checkout')
parser.add_argument('--candidate', action='store_true', help='Compare the pending SDK before it can be installed from npm')
args = parser.parse_args()
if args.candidate and not args.sdk:
    parser.error('--candidate requires a reviewed --sdk checkout')
host = Path(__file__).resolve().parents[1]
dependency = json.loads((host / 'package.json').read_text())['dependencies']['@notegen/plugin-api']
if args.sdk:
    # Keep the SDK repository's Host contract parity workflow compatible.
    package = args.sdk.resolve() / 'packages/plugin-api'
    contract = package / 'src/index.ts'
else:
    package = host / 'node_modules/@notegen/plugin-api'
    contract = package / 'dist/index.js'

metadata = json.loads((package / 'package.json').read_text())
if not args.candidate and metadata['version'] != dependency:
    raise SystemExit(f"Plugin API package version {metadata['version']} differs from host dependency {dependency}")
match = re.search(r"PLUGIN_API_VERSION\s*=\s*['\"]([^'\"]+)['\"]", contract.read_text())
if not match:
    raise SystemExit('Missing exported plugin API version')
version = match.group(1)
if metadata['notegen']['pluginApiVersion'] != version:
    raise SystemExit('Plugin API package metadata differs from its exported protocol version')
native = (host / 'src-tauri/src/plugins.rs').read_text()
match = re.search(r'PLUGIN_API_VERSION: &str = "([^"]+)"', native)
if not match or match.group(1) != version:
    raise SystemExit('Native host protocol version differs from the plugin API package')
frontend = (host / 'src/lib/plugins/capabilities.ts').read_text()
if f"hostApiVersion: string = '{version}'" not in frontend:
    raise SystemExit("Frontend runtime metadata differs from the native host")
schema = json.loads((package / 'schema/plugin-manifest-v1.schema.json').read_text())
permissions = set(schema['$defs']['permissions']['properties'])
# SDK development surfaces that do not yet have a native host.
unreleased = {'canvas.read', 'canvas.write', 'canvas.navigate', 'canvas.export', 'canvas.present',
              'canvas.create', 'knowledge.search', 'knowledge.read', 'files.import'}
permissions -= unreleased
manifest = (host / 'src/lib/plugins/manifest.ts').read_text()
host_names = set(re.findall(r"'([a-z.]+)': permissionDeclarationSchema\.(?:optional|extend)\(", manifest))
def compare(label, names):
    if names != permissions:
        raise SystemExit(f'{label} missing {sorted(permissions - names)} unexpected {sorted(names - permissions)}')
compare('TypeScript manifest', host_names)
for name in permissions:
    if native.count(f'"{name}"') < 2:
        raise SystemExit(f'Rust permission and marketplace check missing {name}')
if args.sdk:
    cli = (args.sdk / 'packages/plugin-cli/src/lib/manifest.ts').read_text()
    compare('SDK CLI', set(re.findall(r"'([a-z.]+)': new Set\(\[", cli.split('} satisfies Record<PluginPermissionName')[0])) - unreleased)
    api = set(re.findall(r"'([a-z.]+)'\?: PluginPermissionDeclaration", contract.read_text())) - unreleased
    compare('SDK declarations', api)
    methods = (host / 'src/lib/plugins/runtime/protocol.ts').read_text().split('] as const')[0]
    # Until the new SDK ships, the pinned host mirrors the same operation helpers.
    shared = package / 'src/note-operations.ts'
    if shared.exists() and shared.read_text().replace("'./index.js'", "'@notegen/plugin-api'") != (host / 'src/lib/plugins/note-operations.ts').read_text():
        raise SystemExit('Saved-note operation helpers differ from the SDK')
    broker = (host / 'src/lib/plugins/broker.ts').read_text()
    for method in re.findall(r"'([\w.]+)'", methods):
        if f"case '{method}'" not in broker:
            raise SystemExit(f'Missing broker handler for {method}')
if args.market:
    market = (args.market / 'tools/market.mjs').read_text().split('const PERMISSIONS = new Set([')[1].split('])')[0]
    compare('Market', set(re.findall(r"'([a-z.]+)'", market)))
print(f"Host and SDK {metadata['version']} use protocol {version}. Installed pin: {dependency}")
