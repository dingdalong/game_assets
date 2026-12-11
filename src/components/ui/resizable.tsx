import type { ComponentProps } from 'react'
import { GripVertical } from 'lucide-react'
import {
  Group,
  Panel,
  Separator,
  type GroupProps,
  type PanelProps,
  type SeparatorProps,
} from 'react-resizable-panels'
import { cn } from '@/lib/utils'

function ResizablePanelGroup({ className, ...props }: GroupProps) {
  return (
    <Group
      data-slot="resizable-panel-group"
      className={cn('flex h-full w-full', className)}
      {...props}
    />
  )
}

function ResizablePanel({ ...props }: PanelProps) {
  return <Panel data-slot="resizable-panel" {...props} />
}

function ResizableHandle({
  withHandle,
  className,
  ...props
}: SeparatorProps & {
  withHandle?: boolean
}) {
  return (
    <Separator
      data-slot="resizable-handle"
      className={cn(
        'relative flex items-center justify-center bg-border transition-colors select-none',
        'after:absolute after:content-[""]',
        'aria-[orientation=vertical]:w-px aria-[orientation=vertical]:after:inset-y-0 aria-[orientation=vertical]:after:left-1/2 aria-[orientation=vertical]:after:w-2 aria-[orientation=vertical]:after:-translate-x-1/2',
        'aria-[orientation=horizontal]:h-px aria-[orientation=horizontal]:w-full aria-[orientation=horizontal]:after:inset-x-0 aria-[orientation=horizontal]:after:top-1/2 aria-[orientation=horizontal]:after:h-2 aria-[orientation=horizontal]:after:-translate-y-1/2 aria-[orientation=horizontal]:[&>div]:rotate-90',
        'data-[separator=hover]:bg-primary/60 data-[separator=active]:bg-primary',
        'focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ring',
        className
      )}
      {...props}
    >
      {withHandle && (
        <div className="z-10 flex h-5 w-3 items-center justify-center rounded-xs border border-border bg-card shadow-xs">
          <GripVertical className="size-2.5 text-muted-foreground" aria-hidden="true" />
        </div>
      )}
    </Separator>
  )
}

export type ResizablePanelGroupProps = ComponentProps<typeof ResizablePanelGroup>
export type ResizablePanelProps = ComponentProps<typeof ResizablePanel>
export type ResizableHandleProps = ComponentProps<typeof ResizableHandle>

export { ResizablePanelGroup, ResizablePanel, ResizableHandle }
