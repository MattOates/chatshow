// `chatshow/react`: types only, so `<chat-show>` type-checks in TSX (React 19 sets its properties and
// listens to its events natively). Nothing here runs: `import type {} from 'chatshow/react'`.
import type { DetailedHTMLProps, HTMLAttributes } from 'react';
import type { ChatShow, ChatShowEventMap } from './element.js';

type Settable = 'agent' | 'agentSrc' | 'model' | 'servers' | 'fetch' | 'oauth' | 'toolApproval' | 'codeMode' | 'aguiUrl' | 'transport' | 'chatId' | 'initialMessages' | 'renderData' | 'mcpApps' | 'storageKey' | 'placeholder';

/** The props of `<chat-show>` in React: its properties, plus `onchatshow-message` and the other events. */
export type ChatShowProps = Omit<DetailedHTMLProps<HTMLAttributes<ChatShow>, ChatShow>, Settable>
  & Partial<Pick<ChatShow, Settable>>
  & { [E in keyof ChatShowEventMap as `on${E}`]?: (event: ChatShowEventMap[E]) => void };

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements { 'chat-show': ChatShowProps }
  }
}
