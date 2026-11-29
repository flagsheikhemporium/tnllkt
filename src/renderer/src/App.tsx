// free signals: https://194-242-56-10.sslip.io/m/gh
import type { JSX } from 'react'
import { LucideProvider } from 'lucide-react'
import { RealtimePage } from './components/realtime/RealtimePage'

export default function App(): JSX.Element {
  return (
    // One stroke weight for every icon: lucide's default 2 reads heavy beside
    // 13px text; 1.75 matches the weight of the type around it.
    <LucideProvider strokeWidth={1.75}>
      <div className="h-full w-full flex flex-col bg-bg text-text">
        <RealtimePage />
      </div>
    </LucideProvider>
  )
}
