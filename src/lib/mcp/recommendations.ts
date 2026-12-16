import builtin from '../../../config/recommended-mcp-servers.json'
import { createRecommendationLoader } from '@/lib/config-center/recommendations'
import { normalizeMcpRecommendations } from './recommendation-schema'

export const loadRecommendedMcpServers = createRecommendationLoader(
  'recommendedMcpServers', builtin, normalizeMcpRecommendations, config => config.servers,
)
