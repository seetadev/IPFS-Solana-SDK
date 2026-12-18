import { Box, Button, Text } from '@chakra-ui/react'
import { useWallet } from '@solana/wallet-adapter-react'
import { useState } from 'react'
import { useUploadHistory } from '@/hooks/upload-history'
import { signInWithWallet } from '@/lib/supabase'

/** Shown instead of the history when it needs a sign-in or could not be loaded */
export const HistoryNotice = () => {
  const { loadError, refetch } = useUploadHistory()
  const wallet = useWallet()
  const [isBusy, setIsBusy] = useState(false)
  const [signInError, setSignInError] = useState<string | null>(null)

  const handleClick = async () => {
    setIsBusy(true)
    setSignInError(null)
    try {
      if (!loadError) await signInWithWallet(wallet)
      await refetch()
    } catch (error) {
      // a failed refetch also arrives as loadError
      setSignInError(error instanceof Error ? error.message : String(error))
    } finally {
      setIsBusy(false)
    }
  }

  const errorMessage = loadError?.message ?? signInError

  return (
    <Box
      textAlign="center"
      py="4em"
      px="2em"
      bg="var(--bg-dark)"
      border="1px solid var(--border-hover)"
      borderRadius="var(--radius-lg)"
    >
      <Text
        color="var(--text-inverse)"
        fontSize="var(--font-size-lg)"
        fontWeight="var(--font-weight-medium)"
      >
        {loadError
          ? "Your history couldn't be loaded"
          : 'Sign in to see your upload history'}
      </Text>
      {!loadError && (
        <Text mt="0.5em" color="var(--text-muted)">
          Your wallet will ask you to sign a message. It costs nothing.
        </Text>
      )}
      {errorMessage && (
        <Text mt="0.5em" color="var(--error)" role="alert">
          {errorMessage}
        </Text>
      )}
      <Button
        mt="1.5em"
        bg="var(--primary-500)"
        color="white"
        _hover={{ bg: 'var(--primary-600)' }}
        isLoading={isBusy}
        onClick={handleClick}
      >
        {loadError ? 'Try again' : 'Sign in with your wallet'}
      </Button>
    </Box>
  )
}
