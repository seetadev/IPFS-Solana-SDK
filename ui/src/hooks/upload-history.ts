import { useAuthContext, useChainContext } from '@/hooks/context'
import { getWalletAccessToken, supabase } from '@/lib/supabase'
import type { DashboardStats, UploadedFile } from '@/lib/types'
import { IS_DEV } from '@/lib/utils'
import {
  Environment as FilEnvironment,
  useUpload as useFilDeposit,
} from '@toju.network/fil'
import { useUpload as useSolUpload } from '@toju.network/sol'
import useSWR from 'swr'
import { useConnection } from 'wagmi'

export function useUploadHistory() {
  const { user: solAddress, network } = useAuthContext()
  const { address: filAddress } = useConnection()

  const { selectedChain } = useChainContext()

  const currentUserAddress = selectedChain === 'sol' ? solAddress : filAddress

  const solClient = useSolUpload(network)
  const filClient = useFilDeposit(
    import.meta.env.VITE_FILECOIN_NETWORK === 'mainnet'
      ? FilEnvironment.mainnet
      : FilEnvironment.calibration,
    IS_DEV ? import.meta.env.VITE_API_URL : (undefined as any),
  )

  const client = selectedChain === 'sol' ? solClient : filClient

  // ponytail: plain fetch because the published @toju.network/sol can't send a
  // token yet; use solClient.getUserUploadHistory(address, 1, 20, token) once it can
  const getSolHistory = async (address: string) => {
    const token = await getWalletAccessToken(address)
    if (!token) return null
    const apiUrl =
      import.meta.env.VITE_API_URL ||
      (network === 'mainnet-beta'
        ? 'https://api.toju.network'
        : 'https://staging-api.toju.network')
    const response = await fetch(
      `${apiUrl}/upload/history?userAddress=${encodeURIComponent(address)}&page=1&limit=20`,
      { headers: { Authorization: `Bearer ${token}` } },
    )
    // the session was revoked or expired: back to the sign-in button
    if (response.status === 401) return null
    const body = await response.json().catch(() => null)
    if (!response.ok || !body)
      throw new Error(
        body?.message || `Failed to load your history (${response.status})`,
      )
    return body
  }

  const { data, error, isLoading, mutate } = useSWR(
    currentUserAddress
      ? ['upload-history', currentUserAddress, network, selectedChain]
      : null,
    async () => {
      if (!currentUserAddress) return null

      const historyData =
        selectedChain === 'sol' && supabase
          ? await getSolHistory(currentUserAddress)
          : await client.getUserUploadHistory(currentUserAddress, 1, 20)

      // signing here would reopen the wallet on every retry and window focus
      if (!historyData) return { needsSignIn: true }

      if (!historyData.data || historyData.data.length === 0) {
        return {
          files: [],
          stats: {
            totalFiles: 0,
            totalStorage: 0,
            totalSpent: 0,
            activeFiles: 0,
          },
        }
      }

      const transformedFiles: Array<UploadedFile> = historyData.data.map(
        (deposit: any) => {
          let status: 'active' | 'expired' | 'pending' = 'active'
          if (deposit.deletionStatus === 'deleted') {
            status = 'expired'
          } else if (deposit.expiresAt) {
            const expirationDate = new Date(deposit.expiresAt)
            const now = new Date()
            if (expirationDate < now) {
              status = 'expired'
            } else if (deposit.deletionStatus === 'warned') {
              status = 'active'
            }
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
            cost: Number(deposit.depositAmount) / 1_000_000_000,
            status,
          }
        },
      )

      const totalStorage = transformedFiles.reduce(
        (sum, file) => sum + file.size,
        0,
      )
      const totalSpent = transformedFiles.reduce(
        (sum, file) => sum + file.cost,
        0,
      )
      const activeFiles = transformedFiles.filter(
        (file) => file.status === 'active',
      ).length

      const stats: DashboardStats = {
        totalFiles: transformedFiles.length,
        totalStorage,
        totalSpent,
        activeFiles,
      }

      return {
        files: transformedFiles,
        stats,
      }
    },
    {
      revalidateOnFocus: true,
      dedupingInterval: 10000,
    },
  )

  const needsSignIn = Boolean(data?.needsSignIn)

  return {
    needsSignIn,
    // a failed background refresh keeps showing the history already loaded
    loadError: error && (!data || needsSignIn) ? (error as Error) : null,
    files: data?.files || [],
    stats: data?.stats || {
      totalFiles: 0,
      totalStorage: 0,
      totalSpent: 0,
      activeFiles: 0,
    },
    isLoading,
    refetch: mutate,
  }
}
