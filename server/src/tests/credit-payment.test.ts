// The neon http driver sends each query through fetch, so the test captures
// the statement creditPayment runs.

const realFetch = globalThis.fetch
const sent: { query: string; params: unknown[] }[] = []

beforeAll(() => {
  process.env.DATABASE_URL = 'postgresql://u:p@ep-test.neon.tech/db'
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)))
    return Response.json({
      fields: [],
      rows: [],
      command: 'UPDATE',
      rowCount: 0,
    })
  }) as typeof fetch
})

afterAll(() => {
  globalThis.fetch = realFetch
})

it('records the payment and updates the upload in one statement, once per hash', async () => {
  const { creditPayment } = await import('../db/uploads.js')
  await expect(
    creditPayment(
      {
        depositId: 1,
        contentCid: 'bafytest',
        transactionHash: 'signature',
        transactionType: 'renewal',
        amountInLamports: 1000,
        durationDays: 30,
        paymentChain: 'fil',
        paymentToken: 'USDFC',
      },
      { deletionStatus: 'active' },
    ),
  ).resolves.toBeNull()
  expect(sent).toHaveLength(1)
  expect(sent[0].params).toEqual(expect.arrayContaining(['fil', 'USDFC']))
  expect(sent[0].query).toMatch(
    /^with "recorded" as \(insert into "transaction" .* on conflict \("transaction_hash"\) do nothing returning "deposit_id"\) update "uploads" set .* where "uploads"."id" in \(select "deposit_id" from "recorded"\)/,
  )
})
