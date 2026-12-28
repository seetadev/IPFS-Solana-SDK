import { Client, Environment } from './client'

export const useUpload = (
  environment: Environment,
  endpoint?: string,
  rpcUrl?: string,
) => {
  const client = new Client({
    // with only an RPC URL, leave the environment out so that the client takes
    // the cluster from the URL instead of assuming testnet
    environment: environment || (rpcUrl ? undefined : Environment.testnet)!,
    ...(endpoint && { endpoint }),
    ...(rpcUrl && { rpcUrl }),
  })
  return client
}

/**
 * @deprecated Use {@link useUpload} instead.
 */
export { useUpload as useDeposit }
