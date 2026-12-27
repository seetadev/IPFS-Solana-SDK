// The transaction table defaults payment_chain/payment_token to sol/SOL, so
// saveTransaction must write them or USDFC payments are recorded as SOL.
// The neon http driver sends each query through fetch, so the test captures
// the INSERT it would run.

const realFetch = globalThis.fetch
const sent: { query: string; params: unknown[] }[] = []

beforeAll(() => {
  process.env.DATABASE_URL = 'postgresql://u:p@ep-test.neon.tech/db'
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)))
    return new Response(
      JSON.stringify({ fields: [], rows: [], command: 'INSERT', rowCount: 0 }),
      { headers: { 'content-type': 'application/json' } },
    )
  }) as typeof fetch
})

afterAll(() => {
  globalThis.fetch = realFetch
})

beforeEach(() => {
  sent.length = 0
})

const save = async (paymentChain: 'sol' | 'fil', paymentToken: string) => {
  const { saveTransaction } = await import('../db/uploads.js')
  await saveTransaction({
    depositId: 1,
    contentCid: 'bafytest',
    transactionHash: '0xabc',
    transactionType: 'initial_deposit',
    amountInLamports: 1000,
    durationDays: 30,
    paymentChain,
    paymentToken,
  } as Parameters<typeof saveTransaction>[0])
  expect(sent).toHaveLength(1)
  return sent[0]
}

describe('saveTransaction', () => {
  it('records the chain and token of a USDFC payment', async () => {
    const { query, params } = await save('fil', 'USDFC')
    expect(query).toContain('"payment_chain"')
    expect(params).toEqual(expect.arrayContaining(['fil', 'USDFC']))
  })

  it('records the chain and token of a SOL payment', async () => {
    const { query, params } = await save('sol', 'SOL')
    expect(query).toContain('"payment_token"')
    expect(params).toEqual(expect.arrayContaining(['sol', 'SOL']))
  })
})
