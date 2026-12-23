import type { AiService } from 'shared';

/** Dokąd trafiają dane — pokazywane w każdej zgodzie na użycie AI. */
export const AI_SERVICE_LABEL: Record<AiService, string> = {
  claude: 'Claude firmy Anthropic, serwery poza UE',
  eu: 'serwer w UE',
};
