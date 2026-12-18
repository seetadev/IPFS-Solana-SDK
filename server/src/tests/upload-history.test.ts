import { jest } from '@jest/globals'

const row = {
  id: 1,
  depositKey: 'BiSWLSfNW7gybsaYenmoau7kxCrYcC33qCGogmN4TBwg',
  contentCid: 'bafybeiblvjr4w2itexqfszg5sdxkufy7turk2k2edlhgixn2leblvycm5i',
  userEmail: 'victim@example.com',
  fileName: 'repro.txt',
  fileType: 'text/plain',
}

// db.select().from().where() resolves to the count, ...orderBy().limit().offset() to the rows
jest.unstable_mockModule('../db/db.js', () => ({
  db: {
    select: (fields?: unknown) => {
      const c: Record<string, unknown> = {}
      for (const m of ['from', 'orderBy', 'limit']) c[m] = () => c
      c.where = () => (fields ? Promise.resolve([{ count: 1 }]) : c)
      c.offset = async () => [row]
      return c
    },
  },
}))
jest.unstable_mockModule('../services/storage/pinata.service.js', () => ({
  gatewayUrl: () => 'https://gateway.example/ipfs/x',
}))
const { getUserHistory } = await import('../db/uploads.js')

describe('getUserHistory', () => {
  it('does not return the email to an unauthenticated caller', async () => {
    const result = await getUserHistory(row.depositKey)
    expect(result?.data).toHaveLength(1)
    expect(result?.data[0]).not.toHaveProperty('userEmail')
    expect(JSON.stringify(result)).not.toContain('victim@example.com')
    expect(result?.data[0]).toMatchObject({
      contentCid: row.contentCid,
      fileName: 'repro.txt',
      url: 'https://gateway.example/ipfs/x',
    })
  })
})
