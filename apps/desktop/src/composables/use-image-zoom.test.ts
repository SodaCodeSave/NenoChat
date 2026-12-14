// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { ZOOM_MAX, ZOOM_MIN, useImageZoom } from './use-image-zoom'

afterEach(() => {
  vi.restoreAllMocks()
})

function imageRef() {
  const el = document.createElement('img')
  el.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      width: 200,
      height: 200,
      right: 200,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect
  return ref<HTMLElement | null>(el)
}

function wheel(deltaY: number, deltaMode = 0): WheelEvent {
  return {
    deltaY,
    deltaMode,
    clientX: 100,
    clientY: 100,
    preventDefault: vi.fn(),
  } as unknown as WheelEvent
}

function pointer(id: number, x: number, y: number, pointerType = 'mouse', button = 0): PointerEvent {
  return {
    pointerId: id,
    pointerType,
    button,
    clientX: x,
    clientY: y,
    preventDefault: vi.fn(),
  } as unknown as PointerEvent
}

describe('图片缩放', () => {
  it('以图片中心为锚点缩放时不产生平移', () => {
    const zoom = useImageZoom({ imageRef: imageRef() })
    zoom.zoomAt(100, 100, 2)
    expect(zoom.scale.value).toBe(2)
    expect(zoom.offsetX.value).toBe(0)
    expect(zoom.offsetY.value).toBe(0)
  })

  it('以指针为锚点缩放时锚点下的内容保持不动', () => {
    const zoom = useImageZoom({ imageRef: imageRef() })
    zoom.zoomAt(150, 100, 2)
    expect(zoom.scale.value).toBe(2)
    expect(zoom.offsetX.value).toBe(-50)
    expect(zoom.offsetY.value).toBe(0)
  })

  it('缩放倍率限制在允许范围内', () => {
    const zoom = useImageZoom({ imageRef: imageRef() })
    zoom.zoomAt(100, 100, 100)
    expect(zoom.scale.value).toBe(ZOOM_MAX)
    zoom.zoomAt(100, 100, 0.0001)
    expect(zoom.scale.value).toBe(ZOOM_MIN)
  })

  it('滚轮阻止默认行为并按需放大缩小', () => {
    const zoom = useImageZoom({ imageRef: imageRef() })
    const down = wheel(-100)
    zoom.onWheel(down)
    expect(down.preventDefault).toHaveBeenCalled()
    expect(zoom.scale.value).toBeGreaterThan(1)

    zoom.onWheel(wheel(100))
    expect(zoom.scale.value).toBeCloseTo(1, 6)
  })

  it('放大后可以拖拽平移，原始比例下拖拽无效', () => {
    const zoom = useImageZoom({ imageRef: imageRef() })
    zoom.onPointerDown(pointer(1, 120, 120))
    zoom.onPointerMove(pointer(1, 140, 130))
    expect(zoom.offsetX.value).toBe(0)
    expect(zoom.offsetY.value).toBe(0)

    zoom.onPointerUp(pointer(1, 140, 130))
    zoom.zoomAt(100, 100, 2)
    zoom.onPointerDown(pointer(2, 120, 120))
    zoom.onPointerMove(pointer(2, 140, 130))
    expect(zoom.offsetX.value).toBe(20)
    expect(zoom.offsetY.value).toBe(10)
    expect(zoom.dragging.value).toBe(true)
    expect(zoom.style.value.transform).toContain('scale(2)')
  })

  it('双指捏合以两指中点为锚点缩放', () => {
    const zoom = useImageZoom({ imageRef: imageRef() })
    zoom.onPointerDown(pointer(1, 100, 90, 'touch'))
    zoom.onPointerDown(pointer(2, 100, 110, 'touch'))
    zoom.onPointerMove(pointer(2, 100, 130, 'touch'))

    expect(zoom.scale.value).toBe(2)
    expect(zoom.offsetX.value).toBe(0)
    expect(zoom.offsetY.value).toBe(-10)
  })

  it('触摸双击复位到原始比例', () => {
    const zoom = useImageZoom({ imageRef: imageRef() })
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
    zoom.zoomAt(150, 100, 2)
    zoom.onPointerDown(pointer(1, 100, 100, 'touch'))
    zoom.onPointerUp(pointer(1, 100, 100, 'touch'))

    now.mockReturnValue(1200)
    zoom.onPointerDown(pointer(2, 100, 100, 'touch'))

    expect(zoom.scale.value).toBe(1)
    expect(zoom.offsetX.value).toBe(0)
    expect(zoom.offsetY.value).toBe(0)
  })

  it('关闭预览后复位清除全部状态', () => {
    const zoom = useImageZoom({ imageRef: imageRef() })
    zoom.zoomAt(150, 100, 2)
    zoom.onPointerDown(pointer(1, 120, 120))
    zoom.onPointerMove(pointer(1, 140, 130))
    zoom.reset()
    expect(zoom.scale.value).toBe(1)
    expect(zoom.offsetX.value).toBe(0)
    expect(zoom.offsetY.value).toBe(0)
    expect(zoom.dragging.value).toBe(false)
  })
})
