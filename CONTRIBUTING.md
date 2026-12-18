# Contributing to toju (keep)

Thanks for your interest in contributing to Toju! This guide will help you get set up for local development.

## Monorepo Structure

```
packages/
  ├── sol/            # Solana SDK (@toju.network/sol)
  ├── fil/            # Filecoin SDK (@toju.network/fil) - in development
  └── eth/            # Ethereum/Base SDK (@toju.network/eth) - planned
ui/                   # React frontend (Vite + Chakra UI)
solana-programs/      # Solana payment contract (Anchor framework)
server/               # Node.js backend (Express + Drizzle)
docs/                 # Mintlify documentation
```

## Prerequisites

- [Rust & Cargo](https://www.rust-lang.org/tools/install)
- [Solana CLI](https://solana.com/docs/intro/installation) - **Use the Anza installer:**
  ```bash
  sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"
  ```
- [Anchor Framework](https://www.anchor-lang.com/docs/installation)
- [Node.js >= 20](https://nodejs.org/en/) and [pnpm](https://pnpm.io/installation)
- [Storacha CLI](https://storacha.network) - `npm install -g @storacha/cli`

## Branch Strategy

- **`main`** - Production branch (deploys to mainnet)
- **`dev`** - Staging branch (deploys to testnet)

All feature branches should be created from and merged into `dev`. After testing on staging, changes are merged from `dev` → `main`.

## Getting Started

### 1. Clone & Install Dependencies

```bash
git clone https://github.com/tojunetwork/afara.git
cd afara
git checkout dev  # Work on the dev branch for staging/testnet
pnpm install
```

### 2. Installing Dependencies in Workspace Packages

This is a pnpm workspace monorepo. Use the `-F` (or `--filter`) flag to install in specific packages:

```bash
pnpm add <package-name> -F server         # server workspace
pnpm add <package-name> -F ui             # UI workspace
pnpm add <package-name> -F @toju.network/sol  # Solana SDK
pnpm add <package-name> -F @toju.network/fil  # Filecoin SDK
pnpm add -D <package-name> -F <workspace>      # dev dependencies
```

**Don't install at root** unless it's a shared dev tool (like TypeScript or ESLint).

## Solana Local Development

### 1. Start Local Validator

```bash
cd solana-programs

# macOS: remove old ledgers and prevent resource fork issues
rm -rf test-ledger
export COPYFILE_DISABLE=true

solana-test-validator
```

### 2. Build & Deploy the Program

In a new terminal:

```bash
cd solana-programs
anchor build
anchor deploy
```

### 3. Airdrop SOL

```bash
solana airdrop 2
```

If rate-limited, retry after a few seconds. Max is 5 SOL per request.

## Server Setup

### Database Setup

The server needs a PostgreSQL database. Each contributor should set up their own instance. Any of these works:

- **[Neon](https://neon.tech)** (what staging and production use): create a project (e.g., `toju-local-dev`) and copy its connection string.
- **[Supabase](https://supabase.com)**: create a project, open **Connect**, and copy a connection string. The direct connection (port 5432) and the transaction pooler (port 6543) both work.
- **Any other Postgres**, for example a local container: `docker run -d -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:17`, then use `postgresql://postgres:postgres@localhost:5432/postgres`.

The server talks to Neon over Neon's HTTP driver and to everything else over [postgres.js](https://github.com/porsager/postgres); it picks one from the `DATABASE_URL` host. Then create the tables and the config row:

```bash
cd server
pnpm db:migrate
pnpm db:seed
```

`pnpm start` runs the migrations against production before it starts the server. To see how a live database compares with `src/db/schema.ts` first, who owns its tables and which migrations it has recorded, run `DATABASE_URL="..." pnpm db:check`. It runs in a read-only transaction and exits 1 if there is anything to report.

The migration tests need a Postgres superuser URL and are skipped without one: `TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres pnpm test`.

### Environment Variables

```bash
cd server
cp .env.example .env
./scripts/generate-admin-key.sh
```

Fill in your `.env`:
- `DATABASE_URL` - Postgres connection string (Neon, Supabase or any Postgres)
- `RESEND_API_KEY` - Get from [resend.com](https://resend.com)
- `BTRSTACK_SOURCE_TOKEN` / `BTRSTACK_SOURCE_ID` - For Betterstack logging
- `ADMIN_KEYPAIR` - Output from generate-admin-key.sh
- `STORACHA_KEY` / `STORACHA_PROOF` - See Storacha setup below
- `SUPABASE_URL` / `SUPABASE_ANON_KEY` - Optional, see Wallet sign-in below

### Wallet Sign-in (optional)

With `SUPABASE_URL` and `SUPABASE_ANON_KEY` (the project's publishable key) set, `GET /upload/history` for Solana wallets answers only the wallet that signed in with [Sign in with Solana](https://supabase.com/docs/guides/auth/auth-web3). Without them the route stays open.

1. In the Supabase dashboard, enable the Solana Web3 wallet provider under **Authentication**. Locally, set `[auth.web3.solana] enabled = true` in `supabase/config.toml` (CLI 3.x: `config.jsonc`).
2. Add the UI's URL (e.g. `http://localhost:3000/**`) to the Redirect URLs under **Authentication**. Supabase rejects messages signed for any other URL.
3. Keep the Web3 rate limit on and consider CAPTCHA; wallet accounts are free to create.
4. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `ui/.env` to the same project.

Setting `SUPABASE_URL` on the server is the step that breaks callers without a token: they get a 401 for Solana history. Set it last, after the UI is deployed with its two variables and SDK users have moved to a `@toju.network/sol` version that takes an `accessToken`. The token has to come from the same Supabase project, so another app needs that project's URL and publishable key, and its own URL in the Redirect URLs. Unset it to open the route again.

### Storacha Setup

Generate `STORACHA_KEY` and `STORACHA_PROOF`:

```bash
# 1. Login to Storacha
storacha login

# 2. Create a space
storacha space create my-space-name

# 3. Generate server agent key
storacha key create
# Output: did:key:z6Mk... (server agent DID)
# Also outputs private key - save as STORACHA_KEY

# 4. Select your space
storacha space use did:key:z6Mk...  # your space DID

# 5. Create delegation with all capabilities
storacha delegation create did:key:z6Mk... \
  --can 'space/*' \
  --can 'blob/*' \
  --can 'index/*' \
  --can 'store/*' \
  --can 'upload/*' \
  --can 'access/*' \
  --can 'filecoin/*' \
  --can 'usage/*' \
  --base64
# Output: base64 string - save as STORACHA_PROOF
```

**Important:** All capabilities above are required:
- `store/*` and `upload/*` - file uploads
- `upload/*` - deleting expired files (`upload/remove`)
- `usage/*` - usage monitoring and reporting

**Finding your server agent DID from an existing key:**
```bash
cd server
node -e "import('@storacha/client/principal/ed25519').then(({Signer}) => console.log(Signer.parse('YOUR_STORACHA_KEY_VALUE').did()))"
```

### Database Migrations

```bash
cd server

# Generate migration files
pnpm db:generate

# Apply migrations
pnpm db:migrate

# Seed config table
pnpm db:seed
```

### Run the Server

```bash
cd server
pnpm dev
```

## SDK Development

### Package Structure

Each blockchain integration has its own package in `packages/`:

- `packages/sol/` - Solana SDK (live on mainnet)
- `packages/fil/` - Filecoin SDK (in development)
- `packages/eth/` - Ethereum/Base SDK (planned)

Each package is independently versioned and published to npm.

### Build an SDK

```bash
# Build Solana SDK
cd packages/sol
pnpm build

# Build Filecoin SDK (when ready)
cd packages/fil
pnpm build
```

### Testing SDK Changes Locally

The UI is already configured to use the workspace SDK. Changes to the SDK are reflected after rebuilding:

```bash
cd packages/sol
pnpm build
```

The `ui/package.json` uses `"@toju.network/sol": "workspace:*"` which symlinks to the local SDK.

## UI Development

```bash
cd ui
pnpm dev
```

## Documentation

We use [Mintlify](https://mintlify.com) for docs.

### Run docs locally

```bash
pnpm docs:dev
```

Starts at `http://localhost:3000` with hot-reload.

### Adding pages

1. Create `.mdx` file in `docs/` (e.g., `docs/sdk/new-feature.mdx`)
2. Add frontmatter:
   ```mdx
   ---
   title: 'Your Page Title'
   description: 'Brief description'
   ---
   ```
3. Add to `docs/mint.json` navigation array

## Code Quality & Pre-Push Checks

Before pushing code, always run these commands to avoid breaking CI:

```bash
# Format all files
pnpm format

# Run linter with auto-fix
pnpm lint

# Run both format + lint
pnpm check

# Check if code passes CI (no auto-fix)
pnpm check:ci
```

**Important:** CI runs `pnpm check:ci` on every push. Make sure it passes locally first.

### Available Scripts

- `pnpm format` - Format code with Biome (auto-fix)
- `pnpm format:check` - Check formatting without fixing
- `pnpm lint` - Lint code with Biome (auto-fix)
- `pnpm lint:check` - Check linting without fixing
- `pnpm check` - Run format + lint with auto-fix
- `pnpm fix` - Fix all issues including unsafe fixes (import sorting, etc.)
- `pnpm check:ci` - Run CI checks (used by GitHub Actions)

## Commit Message Guidelines

Use conventional commits for automatic changelog generation:

```bash
feat: add new feature
fix: resolve bug
chore: update dependencies
feat(sol): add transaction retry logic
fix(fil): resolve USDFC decimals issue
```

See [VERSIONING.md](./VERSIONING.md) for commit message format.

## Notes

- **Program IDL:** Generated at `target/idl/solana_programs.json` after build
- **Program ID:** Pre-generated at `solana-programs/target/deploy/solana_programs-keypair.json`
- **macOS:** Always set `export COPYFILE_DISABLE=true` before `solana-test-validator`
- **Anchor versioning:** Ensure `anchor-lang` in Cargo.toml matches your Anchor CLI version

## Testing the App

### Solana (SOL)

1. Install [Phantom wallet](https://phantom.app/) browser extension
2. Enable testnet in Settings > Developer Settings
3. Get test SOL from [Solana Faucet](https://faucet.solana.com/)
4. Try the app in prod (where you'll need real SOL) [here](https://toju.network) and on [staging](https://staging.toju.network) where you can use testnet SOL.

### Filecoin (USDFC)

To test USDFC payments on the Filecoin Calibration testnet:

1. Install [MetaMask](https://metamask.io/) and add the **Filecoin Calibration** testnet network
2. Get test FIL (tFIL) from the [Calibration Faucet](https://faucet.calibnet.chainsafe-fil.io/funds.html) — you can request up to 100 tFIL twice daily
3. Go to [stg.usdfc.net](https://stg.usdfc.net) and connect your wallet
4. In the **Trove** section, click **Open Trove**, enter your tFIL collateral amount, and confirm the transaction to mint test USDFC
5. On the Dashboard under **Protocol Statistics**, click **Add to Wallet** next to the USDFC contract to import the token into MetaMask
6. Go to [staging.toju.network](https://staging.toju.network), select **FIL** as the payment chain, connect your MetaMask wallet, and upload a file

For more details on minting test USDFC, see the [Secured Finance guide](https://docs.secured.finance/usdfc-stablecoin/getting-started/getting-test-usdfc-on-testnet).

> **Note:** You need tFIL for gas fees even when paying with USDFC. Make sure you have enough tFIL in your wallet before transacting.
