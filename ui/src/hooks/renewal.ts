import { useAuthContext } from '@/hooks/context'
import { API_URL } from '@/lib/utils'
import { useUpload } from '@toju.network/sol'
import useSWR from 'swr'

export const useRenewalCost = (cid: string, duration: number) => {
  const { network } = useAuthContext()
  const client = useUpload(network, API_URL)
  const key = cid && duration ? ['renewal-cost', cid, duration, network] : null

  const { data, error, isLoading } = useSWR(key, async () => {
    const renewalCost = await client.getStorageRenewalCost(cid, duration)
    // the SDK returns null when the server refuses, e.g. for an agent upload
    if (!renewalCost) throw new Error('This file cannot be renewed with SOL')
    return renewalCost
  })

  return {
    data,
    error,
    isLoading,
  }
}
