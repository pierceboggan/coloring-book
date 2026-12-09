import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ColoringCanvasModal } from '@/components/ColoringCanvasModal'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))

const context = {
  clearRect: vi.fn(), drawImage: vi.fn(), beginPath: vi.fn(),
  moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), closePath: vi.fn(),
}

let images: HTMLImageElement[]

beforeEach(() => {
  images = []
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,snapshot')
  vi.stubGlobal('Image', class {
    naturalWidth = 201
    naturalHeight = 101
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    constructor() { images.push(this as unknown as HTMLImageElement) }
    src = ''
  })
  vi.clearAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function openCanvas() {
  render(<ColoringCanvasModal imageUrl="/page.png" imageName="Garden" onClose={vi.fn()} />)
  fireEvent.click(screen.getByText('Draw without dragging'))
}

function loadImage() {
  act(() => images[0].onload?.(new Event('load')))
}

describe('ColoringCanvasModal accessible strokes', () => {
  it('creates a stroke through keyboard-operable controls and allows undo and clear', async () => {
    const user = userEvent.setup()
    openCanvas()
    loadImage()
    expect(screen.getByRole('img', { name: 'Drawing canvas for Garden' })).toBeInTheDocument()
    fireEvent.change(screen.getByRole('slider', { name: 'Start horizontal' }), { target: { value: '10' } })
    const draw = screen.getByRole('button', { name: 'Draw stroke' })
    draw.focus()
    await user.keyboard('{Enter}')
    expect(context.moveTo).toHaveBeenLastCalledWith(20, 50)
    expect(context.lineTo).toHaveBeenLastCalledWith(150, 50)
    expect(context.stroke).toHaveBeenCalledOnce()

    await user.tab()
    // History actions remain normal keyboard-focusable buttons.
    const undo = screen.getByRole('button', { name: 'Undo last stroke' })
    expect(undo).toBeEnabled()
    undo.focus()
    await user.keyboard(' ')
    act(() => images[1].onload?.(new Event('load')))
    expect(screen.getByRole('status')).toHaveTextContent('Last stroke undone.')
    expect(undo).toBeDisabled()

    draw.focus()
    await user.keyboard('{Enter}')
    screen.getByRole('button', { name: 'Clear canvas' }).focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('status')).toHaveTextContent('Canvas cleared.')
    expect(undo).toBeDisabled()
  })

  it('disables alternate drawing until the page loads and on load failure', () => {
    openCanvas()
    expect(screen.getByRole('button', { name: 'Draw stroke' })).toBeDisabled()
    act(() => images[0].onerror?.(new Event('error')))
    expect(screen.getByRole('button', { name: 'Draw stroke' })).toBeDisabled()
    expect(screen.getByText(/could not load this coloring page/)).toBeInTheDocument()
    expect(context.stroke).not.toHaveBeenCalled()
  })

  it('maps boundary positions to the canvas edges', async () => {
    openCanvas()
    loadImage()
    fireEvent.change(screen.getByRole('slider', { name: 'Start horizontal' }), { target: { value: '0' } })
    fireEvent.change(screen.getByRole('slider', { name: 'End vertical' }), { target: { value: '100' } })
    fireEvent.click(screen.getByRole('button', { name: 'Draw stroke' }))
    await waitFor(() => expect(context.lineTo).toHaveBeenLastCalledWith(150, 100))
    expect(context.moveTo).toHaveBeenLastCalledWith(0, 50)
  })
})
