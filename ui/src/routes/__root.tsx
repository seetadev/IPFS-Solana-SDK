import { TanStackDevtools } from '@tanstack/react-devtools'
import { createRootRoute, Outlet } from '@tanstack/react-router'
import { TanStackRouterDevtoolsPanel } from '@tanstack/react-router-devtools'

export const Route = createRootRoute({
  component: () => (
    <>
      <Outlet />
      {import.meta.env.VITE_SOLANA_NETWORK === 'devnet' && (
        <a
          href="https://faucet.solana.com"
          target="_blank"
          rel="noreferrer"
          style={{
            position: 'fixed',
            left: 16,
            bottom: 16,
            zIndex: 1000,
            padding: '6px 12px',
            borderRadius: 8,
            background: '#f5c84c',
            color: '#111',
            fontSize: 13,
            fontWeight: 600,
          }}
        >
          Beta on Solana devnet: test tokens only, get some here
        </a>
      )}
      {import.meta.env.DEV && (
        <TanStackDevtools
          config={{
            position: 'bottom-right',
          }}
          plugins={[
            {
              name: 'Tanstack Router',
              render: <TanStackRouterDevtoolsPanel />,
            },
          ]}
        />
      )}
    </>
  ),
})
