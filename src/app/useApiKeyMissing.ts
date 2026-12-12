import { useQuery } from '@tanstack/react-query'
import { useTRPC } from './trpc'

/**
 * Shared hook returning `true` once `system.status` has loaded and no Gemini API Key is configured.
 * Reads from React Query's shared `system.status` cache so every caller stays in sync automatically.
 */
export function useApiKeyMissing(): boolean {
  const trpc = useTRPC()
  const statusQuery = useQuery(trpc.system.status.queryOptions())
  return statusQuery.data !== undefined && !statusQuery.data.configured
}
