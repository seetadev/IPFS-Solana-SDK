import type { DashboardStats, UploadedFile } from '@/lib/types'
import { getApiBase } from '@/lib/meshkit-guest'
import useSWR from 'swr'
import { useAccount } from 'wagmi'

export function useUploadHistory() {
  const { address } = useAccount()
  const apiBase = getApiBase()

  const { data, error, isLoading, mutate } = useSWR(
    address ? ['upload-history-ppt', address, apiBase] : null,
    async () => {
      const url = new URL(`${apiBase}/upload/history`)
      url.searchParams.set('userAddress', address!.toLowerCase())
      url.searchParams.set('page', '1')
      url.searchParams.set('limit', '50')
      url.searchParams.set('chain', 'arb-one')

      let res: Response
      try {
        res = await fetch(url.toString())
      } catch (err) {
        const detail = err instanceof Error ? err.message : 'network error'
        throw new Error(
          `Cannot reach the storage API at ${apiBase} (${detail})`,
        )
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(
          (body as { message?: string }).message || 'Failed to load history',
        )
      }

      const historyData = await res.json()

      if (!historyData.data || historyData.data.length === 0) {
        return {
          files: [] as UploadedFile[],
          stats: {
            totalFiles: 0,
            totalStorage: 0,
            totalSpent: 0,
            activeFiles: 0,
          } satisfies DashboardStats,
        }
      }

      const transformedFiles: UploadedFile[] = historyData.data
        .filter(
          (deposit: { fileName?: string | null }) =>
            !String(deposit.fileName || '').startsWith('retrieve:'),
        )
        .map(
          (deposit: {
            id: number
            contentCid: string
            fileName?: string | null
            fileSize?: number | null
            fileType?: string | null
            url?: string
            createdAt: string
            transactionHash?: string | null
            durationDays: number
            depositAmount: number
            deletionStatus?: string | null
            expiresAt?: string | null
          }) => {
            let status: 'active' | 'expired' | 'pending' = 'active'
            if (deposit.deletionStatus === 'deleted') {
              status = 'expired'
            } else if (deposit.expiresAt) {
              const expirationDate = new Date(deposit.expiresAt)
              if (expirationDate < new Date()) status = 'expired'
            }

            return {
              id: deposit.id.toString(),
              cid: deposit.contentCid,
              filename: deposit.fileName || 'Unknown File',
              size: Number(deposit.fileSize) || 0,
              type: deposit.fileType || 'application/octet-stream',
              url: deposit.url || '',
              uploadedAt: deposit.createdAt,
              signature: deposit.transactionHash || '',
              duration: deposit.durationDays,
              cost:
                Number(deposit.depositAmount) >= 1000
                  ? Number(deposit.depositAmount) / 1_000_000
                  : Number(deposit.depositAmount) || 0.01,
              status,
            }
          },
        )
        .sort(
          (a: { id: string }, b: { id: string }) => Number(b.id) - Number(a.id),
        )

      // Same content (CID) can have multiple rows when a file was paid for
      // and uploaded more than once. Collapse to one card per CID (latest
      // row wins) so a single file never appears twice in history.
      const byCid = new Map<string, (typeof transformedFiles)[number]>()
      for (const f of transformedFiles) {
        const prev = byCid.get(f.cid)
        if (!prev || Number(f.id) > Number(prev.id)) byCid.set(f.cid, f)
      }
      const dedupedFiles = [...byCid.values()].sort(
        (a, b) => Number(b.id) - Number(a.id),
      )

      const totalStorage = dedupedFiles.reduce((sum, f) => sum + f.size, 0)
      const activeFiles = dedupedFiles.filter(
        (f) => f.status === 'active',
      ).length

      return {
        files: dedupedFiles,
        stats: {
          totalFiles: dedupedFiles.length,
          totalStorage,
          totalSpent: dedupedFiles.reduce((s, f) => s + f.cost, 0),
          activeFiles,
        } satisfies DashboardStats,
      }
    },
    {
      revalidateOnFocus: true,
      dedupingInterval: 10_000,
    },
  )

  return {
    files: data?.files || [],
    stats: data?.stats || {
      totalFiles: 0,
      totalStorage: 0,
      totalSpent: 0,
      activeFiles: 0,
    },
    isLoading: Boolean(address) && isLoading,
    error,
    refetch: mutate,
  }
}
