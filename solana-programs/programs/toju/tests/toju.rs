//! LiteSVM tests for the toju program.
//!
//! Build the program first so `target/deploy/toju.so` exists:
//!   cd solana-programs/programs/toju && cargo build-sbf
//! then run `cargo test` from the same directory.

use anchor_lang::{
    prelude::Pubkey,
    solana_program::{hash::hash, instruction::Instruction},
    system_program, AccountDeserialize, InstructionData, ToAccountMetas,
};
use litesvm::{types::TransactionResult, LiteSVM};
use solana_instruction::error::InstructionError;
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;

const CID: &str = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
const RATE: u64 = 1;
const MIN_DAYS: u32 = 30;
const SOL: u64 = 1_000_000_000;

// error codes, in StorachaError order
const DURATION_TOO_SHORT: u32 = 6000;
const INSUFFICIENT_DEPOSIT: u32 = 6001;
const UNAUTHORIZED_ADMIN: u32 = 6002;
const INVALID_FILE_SIZE: u32 = 6004;
const INVALID_DURATION: u32 = 6005;
const ARITHMETIC_OVERFLOW: u32 = 6006;
const INSUFFICIENT_ESCROW_FUNDS: u32 = 6007;
const INVALID_CID: u32 = 6008;
const INVALID_WITHDRAWAL_WALLET: u32 = 6010;
const CID_TOO_LONG: u32 = 6011;
// errors raised outside the program's own enum
const ACCOUNT_ALREADY_IN_USE: u32 = 0; // system program, from Anchor's `init`
const CONSTRAINT_SEEDS: u32 = 2006; // Anchor
const ACCOUNT_NOT_INITIALIZED: u32 = 3012; // Anchor

fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &toju::ID).0
}

fn config_pda() -> Pubkey {
    pda(&[b"config"])
}

fn escrow_pda() -> Pubkey {
    pda(&[b"escrow"])
}

fn deposit_pda(user: &Pubkey, cid: &str) -> Pubkey {
    pda(&[b"deposit", user.as_ref(), &hash(cid.as_bytes()).to_bytes()])
}

struct Env {
    svm: LiteSVM,
    admin: Keypair,
    wallet: Pubkey,
}

impl Env {
    /// Loads the program and initializes the config with RATE and MIN_DAYS.
    fn new() -> Self {
        let mut svm = LiteSVM::new();
        svm.add_program(
            toju::ID,
            include_bytes!("../../../target/deploy/toju.so"),
        )
        .expect("load target/deploy/toju.so; run cargo build-sbf first");
        let admin = Keypair::new();
        svm.airdrop(&admin.pubkey(), 100 * SOL).unwrap();
        let wallet = Pubkey::new_unique();

        let mut env = Env { svm, admin, wallet };
        let ix = Instruction {
            program_id: toju::ID,
            accounts: toju::accounts::InitializeConfig {
                config: config_pda(),
                escrow_vault: escrow_pda(),
                admin: env.admin.pubkey(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: toju::instruction::InitializeConfig {
                admin_key: env.admin.pubkey(),
                rate_per_byte_per_day: RATE,
                min_duration_days: MIN_DAYS,
                withdrawal_wallet: wallet,
            }
            .data(),
        };
        let admin = env.admin.insecure_clone();
        env.send(ix, &admin).unwrap();
        env
    }

    fn send(&mut self, ix: Instruction, signer: &Keypair) -> TransactionResult {
        let tx = Transaction::new_signed_with_payer(
            &[ix],
            Some(&signer.pubkey()),
            &[signer],
            self.svm.latest_blockhash(),
        );
        let res = self.svm.send_transaction(tx);
        self.svm.expire_blockhash();
        res
    }

    fn user(&mut self) -> Keypair {
        let user = Keypair::new();
        self.svm.airdrop(&user.pubkey(), 10 * SOL).unwrap();
        user
    }

    fn lamports(&self, key: &Pubkey) -> u64 {
        self.svm.get_account(key).map(|a| a.lamports).unwrap_or(0)
    }

    fn account<T: AccountDeserialize>(&self, key: &Pubkey) -> T {
        let acc = self.svm.get_account(key).expect("account exists");
        T::try_deserialize(&mut acc.data.as_slice()).unwrap()
    }

    fn deposit_ix(&self, user: &Pubkey, cid: &str, size: u64, days: u32, amount: u64) -> Instruction {
        Instruction {
            program_id: toju::ID,
            accounts: toju::accounts::CreateDeposit {
                deposit: deposit_pda(user, cid),
                escrow_vault: escrow_pda(),
                config: config_pda(),
                user: *user,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: toju::instruction::CreateDeposit {
                content_cid: cid.into(),
                file_size: size,
                duration_days: days,
                deposit_amount: amount,
            }
            .data(),
        }
    }

    fn extend_ix(&self, user: &Pubkey, cid: &str, days: u32, cost: u64) -> Instruction {
        Instruction {
            program_id: toju::ID,
            accounts: toju::accounts::ExtendStorageDuration {
                deposit: deposit_pda(user, cid),
                escrow_vault: escrow_pda(),
                config: config_pda(),
                user: *user,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: toju::instruction::ExtendStorageDuration {
                content_cid: cid.into(),
                duration: days,
                storage_extension_cost: cost,
            }
            .data(),
        }
    }

    fn withdraw_ix(&self, admin: &Pubkey, wallet: &Pubkey, amount: u64) -> Instruction {
        Instruction {
            program_id: toju::ID,
            accounts: toju::accounts::WithdrawFees {
                escrow_vault: escrow_pda(),
                config: config_pda(),
                admin: *admin,
                withdrawal_wallet: *wallet,
            }
            .to_account_metas(None),
            data: toju::instruction::WithdrawFees { amount }.data(),
        }
    }

    fn update_rate_ix(&self, admin: &Pubkey, new_rate: u64) -> Instruction {
        Instruction {
            program_id: toju::ID,
            accounts: toju::accounts::UpdateConfig {
                config: config_pda(),
                admin: *admin,
            }
            .to_account_metas(None),
            data: toju::instruction::UpdateRate { new_rate }.data(),
        }
    }

    fn update_min_duration_ix(&self, admin: &Pubkey, new_min_duration: u32) -> Instruction {
        Instruction {
            program_id: toju::ID,
            accounts: toju::accounts::UpdateConfig {
                config: config_pda(),
                admin: *admin,
            }
            .to_account_metas(None),
            data: toju::instruction::UpdateMinDuration { new_min_duration }.data(),
        }
    }
}

/// Asserts the transaction failed with the given custom program error.
fn assert_err(res: TransactionResult, code: u32) {
    let err = res.expect_err("transaction should fail").err;
    assert_eq!(
        err,
        TransactionError::InstructionError(0, InstructionError::Custom(code))
    );
}

#[test]
fn initialize_config_stores_parameters() {
    let env = Env::new();
    let config: toju::Config = env.account(&config_pda());
    assert_eq!(config.admin_key, env.admin.pubkey());
    assert_eq!(config.rate_per_byte_per_day, RATE);
    assert_eq!(config.min_duration_days, MIN_DAYS);
    assert_eq!(config.withdrawal_wallet, env.wallet);
}

#[test]
fn create_deposit_records_upload_and_funds_escrow() {
    let mut env = Env::new();
    let user = env.user();
    let before = env.lamports(&escrow_pda());

    let ix = env.deposit_ix(&user.pubkey(), CID, 1_000, MIN_DAYS, 30_000);
    env.send(ix, &user).unwrap();

    assert_eq!(env.lamports(&escrow_pda()), before + 30_000);
    let deposit: toju::Deposit = env.account(&deposit_pda(&user.pubkey(), CID));
    assert_eq!(deposit.deposit_key, user.pubkey());
    assert_eq!(deposit.content_cid, CID);
    assert_eq!(deposit.file_size, 1_000);
    assert_eq!(deposit.duration_days, MIN_DAYS);
    assert_eq!(deposit.deposit_amount, 30_000);
    let escrow: toju::EscrowVault = env.account(&escrow_pda());
    assert_eq!(escrow.total_deposits, 30_000);
}

#[test]
fn create_deposit_rejects_bad_input() {
    let mut env = Env::new();
    let user = env.user();
    let key = user.pubkey();

    let cases = [
        (env.deposit_ix(&key, CID, 1_000, MIN_DAYS - 1, 30_000), DURATION_TOO_SHORT),
        (env.deposit_ix(&key, CID, 1_000, MIN_DAYS, 29_999), INSUFFICIENT_DEPOSIT),
        (env.deposit_ix(&key, CID, 0, MIN_DAYS, 30_000), INVALID_FILE_SIZE),
        (env.deposit_ix(&key, "not-a-cid", 1_000, MIN_DAYS, 30_000), INVALID_CID),
        (env.deposit_ix(&key, CID, u64::MAX, MIN_DAYS, 30_000), ARITHMETIC_OVERFLOW),
    ];
    for (ix, code) in cases {
        assert_err(env.send(ix, &user), code);
    }
}

#[test]
fn create_deposit_twice_for_same_cid_fails() {
    let mut env = Env::new();
    let user = env.user();
    let ix = env.deposit_ix(&user.pubkey(), CID, 1_000, MIN_DAYS, 30_000);
    env.send(ix.clone(), &user).unwrap();
    assert_err(env.send(ix, &user), ACCOUNT_ALREADY_IN_USE);
}

#[test]
fn extend_storage_adds_days_and_cost() {
    let mut env = Env::new();
    let user = env.user();
    let ix = env.deposit_ix(&user.pubkey(), CID, 1_000, MIN_DAYS, 30_000);
    env.send(ix, &user).unwrap();

    let ix = env.extend_ix(&user.pubkey(), CID, 7, 7_000);
    env.send(ix, &user).unwrap();

    let deposit: toju::Deposit = env.account(&deposit_pda(&user.pubkey(), CID));
    assert_eq!(deposit.duration_days, MIN_DAYS + 7);
    assert_eq!(deposit.deposit_amount, 37_000);
    let escrow: toju::EscrowVault = env.account(&escrow_pda());
    assert_eq!(escrow.total_deposits, 37_000);
}

#[test]
fn extend_storage_rejects_bad_input() {
    let mut env = Env::new();
    let user = env.user();
    let ix = env.deposit_ix(&user.pubkey(), CID, 1_000, MIN_DAYS, 30_000);
    env.send(ix, &user).unwrap();

    let ix = env.extend_ix(&user.pubkey(), CID, 0, 0);
    assert_err(env.send(ix, &user), INVALID_DURATION);
    let ix = env.extend_ix(&user.pubkey(), CID, 7, 6_999);
    assert_err(env.send(ix, &user), INSUFFICIENT_DEPOSIT);
}

#[test]
fn extend_storage_by_another_wallet_fails() {
    let mut env = Env::new();
    let owner = env.user();
    let other = env.user();
    let ix = env.deposit_ix(&owner.pubkey(), CID, 1_000, MIN_DAYS, 30_000);
    env.send(ix, &owner).unwrap();

    // the deposit PDA is seeded by the signer, so another wallet has no deposit to extend
    let ix = env.extend_ix(&other.pubkey(), CID, 7, 7_000);
    assert_err(env.send(ix, &other), ACCOUNT_NOT_INITIALIZED);

    // passing the owner's deposit while signing as another wallet fails the seeds check
    let mut ix = env.extend_ix(&other.pubkey(), CID, 7, 7_000);
    ix.accounts[0].pubkey = deposit_pda(&owner.pubkey(), CID);
    assert_err(env.send(ix, &other), CONSTRAINT_SEEDS);
}

#[test]
fn create_deposit_rejects_a_cid_longer_than_200_characters() {
    // a valid CIDv1 written in base2 (multibase prefix '0'): 1 + 36 * 8 = 289 characters
    let mut bytes = vec![0x01, 0x55, 0x12, 0x20];
    bytes.extend([7u8; 32]);
    let long_cid: String = std::iter::once("0".to_string())
        .chain(bytes.iter().map(|b| format!("{b:08b}")))
        .collect();
    assert_eq!(long_cid.len(), 289);

    let mut env = Env::new();
    let user = env.user();
    let ix = env.deposit_ix(&user.pubkey(), &long_cid, 1_000, MIN_DAYS, 30_000);
    assert_err(env.send(ix, &user), CID_TOO_LONG);
}

#[test]
fn admin_withdraws_to_configured_wallet() {
    let mut env = Env::new();
    let user = env.user();
    // pay more than the minimum so the withdrawal leaves the wallet rent-exempt
    let ix = env.deposit_ix(&user.pubkey(), CID, 1_000, MIN_DAYS, 2 * SOL);
    env.send(ix, &user).unwrap();

    let admin = env.admin.insecure_clone();
    let wallet = env.wallet;
    let ix = env.withdraw_ix(&admin.pubkey(), &wallet, SOL);
    env.send(ix, &admin).unwrap();
    assert_eq!(env.lamports(&wallet), SOL);
}

#[test]
fn withdraw_rejects_non_admin_wrong_wallet_and_overdraw() {
    let mut env = Env::new();
    let user = env.user();
    let ix = env.deposit_ix(&user.pubkey(), CID, 1_000, MIN_DAYS, 30_000);
    env.send(ix, &user).unwrap();
    let wallet = env.wallet;
    let admin = env.admin.insecure_clone();

    let ix = env.withdraw_ix(&user.pubkey(), &wallet, 1_000);
    assert_err(env.send(ix, &user), UNAUTHORIZED_ADMIN);

    let ix = env.withdraw_ix(&admin.pubkey(), &Pubkey::new_unique(), 1_000);
    assert_err(env.send(ix, &admin), INVALID_WITHDRAWAL_WALLET);

    let too_much = env.lamports(&escrow_pda()) + 1;
    let ix = env.withdraw_ix(&admin.pubkey(), &wallet, too_much);
    assert_err(env.send(ix, &admin), INSUFFICIENT_ESCROW_FUNDS);
}

#[test]
fn only_admin_updates_rate() {
    let mut env = Env::new();
    let user = env.user();
    let ix = env.update_rate_ix(&user.pubkey(), 5);
    assert_err(env.send(ix, &user), UNAUTHORIZED_ADMIN);

    let admin = env.admin.insecure_clone();
    let ix = env.update_rate_ix(&admin.pubkey(), 5);
    env.send(ix, &admin).unwrap();
    let config: toju::Config = env.account(&config_pda());
    assert_eq!(config.rate_per_byte_per_day, 5);
}

#[test]
fn deposit_and_extend_charge_size_times_days_times_rate() {
    // every other test runs at RATE = 1, where a dropped rate factor goes unnoticed
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    let ix = env.update_rate_ix(&admin.pubkey(), 3);
    env.send(ix, &admin).unwrap();
    let user = env.user();
    let key = user.pubkey();

    let ix = env.deposit_ix(&key, CID, 1_000, MIN_DAYS, 1_000 * MIN_DAYS as u64 * 3 - 1);
    assert_err(env.send(ix, &user), INSUFFICIENT_DEPOSIT);
    let ix = env.deposit_ix(&key, CID, 1_000, MIN_DAYS, 1_000 * MIN_DAYS as u64 * 3);
    env.send(ix, &user).unwrap();

    let ix = env.extend_ix(&key, CID, 7, 1_000 * 7 * 3 - 1);
    assert_err(env.send(ix, &user), INSUFFICIENT_DEPOSIT);
    let ix = env.extend_ix(&key, CID, 7, 1_000 * 7 * 3);
    env.send(ix, &user).unwrap();

    let deposit: toju::Deposit = env.account(&deposit_pda(&key, CID));
    assert_eq!(deposit.deposit_amount, 1_000 * (MIN_DAYS as u64 + 7) * 3);
}

#[test]
fn only_admin_updates_min_duration_and_deposits_follow_it() {
    let mut env = Env::new();
    let user = env.user();
    let key = user.pubkey();

    let ix = env.update_min_duration_ix(&key, 7);
    assert_err(env.send(ix, &user), UNAUTHORIZED_ADMIN);
    let ix = env.deposit_ix(&key, CID, 1_000, 7, 7_000);
    assert_err(env.send(ix, &user), DURATION_TOO_SHORT);

    let admin = env.admin.insecure_clone();
    let ix = env.update_min_duration_ix(&admin.pubkey(), 7);
    env.send(ix, &admin).unwrap();
    let config: toju::Config = env.account(&config_pda());
    assert_eq!(config.min_duration_days, 7);

    let ix = env.deposit_ix(&key, CID, 1_000, 6, 6_000);
    assert_err(env.send(ix, &user), DURATION_TOO_SHORT);
    let ix = env.deposit_ix(&key, CID, 1_000, 7, 7_000);
    env.send(ix, &user).unwrap();
}
