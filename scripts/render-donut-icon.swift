#!/usr/bin/env swift
// 使用 macOS 原生 CoreGraphics 繪製 1024x1024 雙甜甜圈交錯圖示（搭配咖啡、棒棒糖、糖果）
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let outPath = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "assets/icon.png"
let size = 1024
let width = CGFloat(size)
let height = CGFloat(size)

let colorSpace = CGColorSpaceCreateDeviceRGB()
guard let ctx = CGContext(
  data: nil,
  width: size,
  height: size,
  bitsPerComponent: 8,
  bytesPerRow: size * 4,
  space: colorSpace,
  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
) else {
  fputs("Failed to create CGContext\n", stderr)
  exit(1)
}

ctx.setAllowsAntialiasing(true)
ctx.setShouldAntialias(true)
ctx.interpolationQuality = .high

// 轉換為左上角為原點（與 SVG / CSS 座標一致）
ctx.translateBy(x: 0, y: height)
ctx.scaleBy(x: 1, y: -1)

func rgba(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1.0) -> CGColor {
  CGColor(colorSpace: colorSpace, components: [r / 255.0, g / 255.0, b / 255.0, a])!
}

func roundedRectPath(_ rect: CGRect, radius: CGFloat) -> CGPath {
  CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
}

func fillLinearGradient(in path: CGPath, colors: [CGColor], locations: [CGFloat], start: CGPoint, end: CGPoint) {
  ctx.saveGState()
  ctx.addPath(path)
  ctx.clip()
  if let grad = CGGradient(colorsSpace: colorSpace, colors: colors as CFArray, locations: locations) {
    ctx.drawLinearGradient(grad, start: start, end: end, options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
  }
  ctx.restoreGState()
}

func fillRadialGradient(in path: CGPath, colors: [CGColor], locations: [CGFloat], center: CGPoint, radius: CGFloat, startCenter: CGPoint? = nil) {
  ctx.saveGState()
  ctx.addPath(path)
  ctx.clip()
  if let grad = CGGradient(colorsSpace: colorSpace, colors: colors as CFArray, locations: locations) {
    ctx.drawRadialGradient(
      grad,
      startCenter: startCenter ?? center,
      startRadius: 0,
      endCenter: center,
      endRadius: radius,
      options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
    )
  }
  ctx.restoreGState()
}

func drawSparkle(cx: CGFloat, cy: CGFloat, r: CGFloat, color: CGColor) {
  ctx.saveGState()
  ctx.setFillColor(color)
  let p = CGMutablePath()
  p.move(to: CGPoint(x: cx, y: cy - r))
  p.addQuadCurve(to: CGPoint(x: cx + r, y: cy), control: CGPoint(x: cx + r * 0.18, y: cy - r * 0.18))
  p.addQuadCurve(to: CGPoint(x: cx, y: cy + r), control: CGPoint(x: cx + r * 0.18, y: cy + r * 0.18))
  p.addQuadCurve(to: CGPoint(x: cx - r, y: cy), control: CGPoint(x: cx - r * 0.18, y: cy + r * 0.18))
  p.addQuadCurve(to: CGPoint(x: cx, y: cy - r), control: CGPoint(x: cx - r * 0.18, y: cy - r * 0.18))
  p.closeSubpath()
  ctx.addPath(p)
  ctx.fillPath()
  ctx.restoreGState()
}

// ---------------------------------------------------------------- 1. macOS 圓角矩形底板
let iconRect = CGRect(x: 72, y: 72, width: 880, height: 880)
let iconPath = roundedRectPath(iconRect, radius: 196)

// 外陰影
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -14), blur: 32, color: rgba(92, 42, 62, 0.28))
ctx.setFillColor(rgba(255, 240, 235, 1))
ctx.addPath(iconPath)
ctx.fillPath()
ctx.restoreGState()

// 溫暖粉嫩奶油漸層背景
fillLinearGradient(
  in: iconPath,
  colors: [rgba(255, 248, 236), rgba(255, 224, 218), rgba(255, 206, 228)],
  locations: [0.0, 0.52, 1.0],
  start: CGPoint(x: 110, y: 90),
  end: CGPoint(x: 910, y: 940)
)

// 中央柔光暈
ctx.saveGState()
ctx.addPath(iconPath)
ctx.clip()
if let glow = CGGradient(
  colorsSpace: colorSpace,
  colors: [rgba(255, 255, 255, 0.72), rgba(255, 240, 245, 0.0)] as CFArray,
  locations: [0.0, 1.0]
) {
  ctx.drawRadialGradient(glow, startCenter: CGPoint(x: 512, y: 470), startRadius: 20, endCenter: CGPoint(x: 512, y: 470), endRadius: 430, options: [])
}

// 柔和背景糖粉點點與星芒
let bgDots: [(CGFloat, CGFloat, CGFloat, CGColor)] = [
  (185, 420, 9, rgba(255, 175, 204, 0.65)),
  (845, 445, 10, rgba(255, 202, 134, 0.65)),
  (512, 178, 8, rgba(255, 150, 190, 0.6)),
  (515, 855, 9, rgba(162, 225, 212, 0.75)),
  (265, 845, 7, rgba(255, 180, 140, 0.65)),
  (755, 185, 7, rgba(190, 168, 245, 0.65)),
]
for (x, y, r, c) in bgDots {
  ctx.setFillColor(c)
  ctx.fillEllipse(in: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2))
}
drawSparkle(cx: 486, cy: 215, r: 22, color: rgba(255, 255, 255, 0.92))
drawSparkle(cx: 855, cy: 565, r: 18, color: rgba(255, 255, 255, 0.9))
drawSparkle(cx: 170, cy: 560, r: 16, color: rgba(255, 255, 255, 0.88))
drawSparkle(cx: 530, cy: 810, r: 20, color: rgba(255, 255, 255, 0.9))

// ---------------------------------------------------------------- 2. 左上角：熱拿鐵咖啡杯
func drawCoffeeCup(cx: CGFloat, cy: CGFloat) {
  ctx.saveGState()
  ctx.translateBy(x: cx, y: cy)
  ctx.rotate(by: -0.16)

  // 熱氣
  ctx.setStrokeColor(rgba(255, 255, 255, 0.85))
  ctx.setLineWidth(7)
  ctx.setLineCap(.round)
  for sx in [-22.0, 2.0, 26.0] as [CGFloat] {
    let steam = CGMutablePath()
    steam.move(to: CGPoint(x: sx, y: -62))
    steam.addCurve(to: CGPoint(x: sx + 4, y: -112), control1: CGPoint(x: sx - 14, y: -78), control2: CGPoint(x: sx + 16, y: -94))
    ctx.addPath(steam)
    ctx.strokePath()
  }

  // 杯盤陰影與杯盤
  ctx.saveGState()
  ctx.setShadow(offset: CGSize(width: 0, height: -8), blur: 16, color: rgba(110, 58, 44, 0.25))
  let saucer = CGPath(ellipseIn: CGRect(x: -76, y: 34, width: 152, height: 34), transform: nil)
  ctx.setFillColor(rgba(255, 250, 246))
  ctx.addPath(saucer)
  ctx.fillPath()
  ctx.restoreGState()
  ctx.setStrokeColor(rgba(232, 206, 194))
  ctx.setLineWidth(3)
  ctx.addPath(saucer)
  ctx.strokePath()

  // 杯耳
  ctx.saveGState()
  ctx.setStrokeColor(rgba(255, 248, 242))
  ctx.setLineWidth(14)
  ctx.addArc(center: CGPoint(x: 56, y: 2), radius: 22, startAngle: -.pi / 2, endAngle: .pi / 2, clockwise: false)
  ctx.strokePath()
  ctx.setStrokeColor(rgba(232, 204, 190))
  ctx.setLineWidth(3)
  ctx.addArc(center: CGPoint(x: 56, y: 2), radius: 29, startAngle: -.pi / 2, endAngle: .pi / 2, clockwise: false)
  ctx.strokePath()
  ctx.restoreGState()

  // 杯身
  let cupBody = CGMutablePath()
  cupBody.move(to: CGPoint(x: -56, y: -36))
  cupBody.addLine(to: CGPoint(x: 56, y: -36))
  cupBody.addQuadCurve(to: CGPoint(x: 38, y: 46), control: CGPoint(x: 54, y: 26))
  cupBody.addQuadCurve(to: CGPoint(x: -38, y: 46), control: CGPoint(x: 0, y: 56))
  cupBody.addQuadCurve(to: CGPoint(x: -56, y: -36), control: CGPoint(x: -54, y: 26))
  cupBody.closeSubpath()
  fillLinearGradient(
    in: cupBody,
    colors: [rgba(255, 252, 249), rgba(246, 228, 218)],
    locations: [0.0, 1.0],
    start: CGPoint(x: -56, y: -36),
    end: CGPoint(x: 56, y: 46)
  )

  // 杯口與咖啡液面
  let rim = CGPath(ellipseIn: CGRect(x: -56, y: -52, width: 112, height: 32), transform: nil)
  ctx.setFillColor(rgba(255, 252, 249))
  ctx.addPath(rim)
  ctx.fillPath()
  let coffee = CGPath(ellipseIn: CGRect(x: -48, y: -47, width: 96, height: 22), transform: nil)
  fillRadialGradient(
    in: coffee,
    colors: [rgba(182, 118, 72), rgba(114, 62, 34)],
    locations: [0.0, 1.0],
    center: CGPoint(x: 0, y: -36),
    radius: 52
  )

  // 愛心拉花
  ctx.setFillColor(rgba(255, 246, 236, 0.92))
  let heart = CGMutablePath()
  heart.move(to: CGPoint(x: 0, y: -31))
  heart.addCurve(to: CGPoint(x: -14, y: -40), control1: CGPoint(x: -12, y: -33), control2: CGPoint(x: -16, y: -37))
  heart.addCurve(to: CGPoint(x: 0, y: -38), control1: CGPoint(x: -12, y: -43), control2: CGPoint(x: -4, y: -43))
  heart.addCurve(to: CGPoint(x: 14, y: -40), control1: CGPoint(x: 4, y: -43), control2: CGPoint(x: 12, y: -43))
  heart.addCurve(to: CGPoint(x: 0, y: -31), control1: CGPoint(x: 16, y: -37), control2: CGPoint(x: 12, y: -33))
  heart.closeSubpath()
  ctx.addPath(heart)
  ctx.fillPath()

  ctx.restoreGState()
}

// ---------------------------------------------------------------- 3. 棒棒糖（螺旋糖果）
func drawLollipop(cx: CGFloat, cy: CGFloat, radius: CGFloat, angle: CGFloat, mainColor: CGColor, swirlColor: CGColor) {
  ctx.saveGState()
  ctx.translateBy(x: cx, y: cy)
  ctx.rotate(by: angle)

  // 白色棒棒糖棍
  ctx.saveGState()
  ctx.setShadow(offset: CGSize(width: 0, height: -4), blur: 8, color: rgba(90, 40, 60, 0.2))
  let stick = roundedRectPath(CGRect(x: -7, y: radius - 6, width: 14, height: 112), radius: 7)
  fillLinearGradient(in: stick, colors: [rgba(255, 255, 255), rgba(236, 224, 228)], locations: [0, 1], start: CGPoint(x: -7, y: 0), end: CGPoint(x: 7, y: 0))
  ctx.restoreGState()

  // 糖體陰影與漸層圓
  let disc = CGPath(ellipseIn: CGRect(x: -radius, y: -radius, width: radius * 2, height: radius * 2), transform: nil)
  ctx.saveGState()
  ctx.setShadow(offset: CGSize(width: 0, height: -8), blur: 16, color: rgba(110, 42, 72, 0.28))
  ctx.setFillColor(mainColor)
  ctx.addPath(disc)
  ctx.fillPath()
  ctx.restoreGState()

  // 螺旋紋
  ctx.saveGState()
  ctx.addPath(disc)
  ctx.clip()
  let spiral = CGMutablePath()
  let turns: CGFloat = 3.2
  let steps = 140
  for i in 0...steps {
    let t = CGFloat(i) / CGFloat(steps)
    let theta = t * turns * 2 * .pi
    let r = t * (radius * 0.96)
    let pt = CGPoint(x: cos(theta) * r, y: sin(theta) * r)
    if i == 0 { spiral.move(to: pt) } else { spiral.addLine(to: pt) }
  }
  ctx.setStrokeColor(swirlColor)
  ctx.setLineWidth(radius * 0.21)
  ctx.setLineCap(.round)
  ctx.addPath(spiral)
  ctx.strokePath()

  // 亮面反光
  let gloss = CGPath(ellipseIn: CGRect(x: -radius * 0.62, y: -radius * 0.72, width: radius * 0.95, height: radius * 0.48), transform: nil)
  ctx.setFillColor(rgba(255, 255, 255, 0.42))
  ctx.addPath(gloss)
  ctx.fillPath()
  ctx.restoreGState()

  ctx.restoreGState()
}

// ---------------------------------------------------------------- 4. 包裝糖果
func drawCandy(cx: CGFloat, cy: CGFloat, angle: CGFloat, bodyColor1: CGColor, bodyColor2: CGColor, stripeColor: CGColor) {
  ctx.saveGState()
  ctx.translateBy(x: cx, y: cy)
  ctx.rotate(by: angle)

  ctx.saveGState()
  ctx.setShadow(offset: CGSize(width: 0, height: -6), blur: 12, color: rgba(100, 48, 68, 0.25))

  // 左右扭結糖果紙
  for dir in [-1.0, 1.0] as [CGFloat] {
    let tail = CGMutablePath()
    tail.move(to: CGPoint(x: dir * 32, y: 0))
    tail.addLine(to: CGPoint(x: dir * 68, y: -24))
    tail.addQuadCurve(to: CGPoint(x: dir * 68, y: 24), control: CGPoint(x: dir * 78, y: 0))
    tail.closeSubpath()
    ctx.setFillColor(bodyColor2)
    ctx.addPath(tail)
    ctx.fillPath()
  }

  // 糖果本體
  let body = CGPath(ellipseIn: CGRect(x: -40, y: -28, width: 80, height: 56), transform: nil)
  fillLinearGradient(in: body, colors: [bodyColor1, bodyColor2], locations: [0, 1], start: CGPoint(x: -40, y: -28), end: CGPoint(x: 40, y: 28))
  ctx.restoreGState()

  // 條紋與高光
  ctx.saveGState()
  ctx.addPath(body)
  ctx.clip()
  ctx.setStrokeColor(stripeColor)
  ctx.setLineWidth(9)
  for sx in [-18.0, 0.0, 18.0] as [CGFloat] {
    ctx.move(to: CGPoint(x: sx - 10, y: -32))
    ctx.addLine(to: CGPoint(x: sx + 10, y: 32))
    ctx.strokePath()
  }
  ctx.setFillColor(rgba(255, 255, 255, 0.45))
  ctx.fillEllipse(in: CGRect(x: -24, y: -20, width: 42, height: 14))
  ctx.restoreGState()

  ctx.restoreGState()
}

// ---------------------------------------------------------------- 5. 咖啡豆點綴
func drawCoffeeBean(cx: CGFloat, cy: CGFloat, angle: CGFloat) {
  ctx.saveGState()
  ctx.translateBy(x: cx, y: cy)
  ctx.rotate(by: angle)
  let bean = CGPath(ellipseIn: CGRect(x: -18, y: -12, width: 36, height: 24), transform: nil)
  fillLinearGradient(in: bean, colors: [rgba(130, 74, 44), rgba(74, 38, 22)], locations: [0, 1], start: CGPoint(x: -18, y: -12), end: CGPoint(x: 18, y: 12))
  let crease = CGMutablePath()
  crease.move(to: CGPoint(x: -14, y: 0))
  crease.addCurve(to: CGPoint(x: 14, y: 0), control1: CGPoint(x: -5, y: -5), control2: CGPoint(x: 5, y: 5))
  ctx.setStrokeColor(rgba(48, 22, 12, 0.85))
  ctx.setLineWidth(3)
  ctx.addPath(crease)
  ctx.strokePath()
  ctx.restoreGState()
}

// ---------------------------------------------------------------- 6. 甜甜圈繪製函式（支援完整或區域裁切以做交錯感）
struct DonutStyle {
  let glazeLight: CGColor
  let glazeMid: CGColor
  let glazeDark: CGColor
  let drizzleColor: CGColor?
  let sprinkles: [(CGFloat, CGFloat, CGFloat, CGColor)] // (angleRad, radiusRatio, rotRad, color)
}

func makeWavyRingPath(cx: CGFloat, cy: CGFloat, outerR: CGFloat, innerR: CGFloat, waves: Int, amp: CGFloat, phase: CGFloat) -> CGPath {
  let p = CGMutablePath()
  let steps = 180
  for i in 0...steps {
    let t = CGFloat(i) / CGFloat(steps) * 2 * .pi
    let r = outerR + sin(t * CGFloat(waves) + phase) * amp
    let pt = CGPoint(x: cx + cos(t) * r, y: cy + sin(t) * r)
    if i == 0 { p.move(to: pt) } else { p.addLine(to: pt) }
  }
  p.closeSubpath()
  // 內孔（反方向以 even-odd 挖空）
  for i in 0...steps {
    let t = -CGFloat(i) / CGFloat(steps) * 2 * .pi
    let r = innerR + sin(t * CGFloat(waves / 2) + phase) * (amp * 0.35)
    let pt = CGPoint(x: cx + cos(t) * r, y: cy + sin(t) * r)
    if i == 0 { p.move(to: pt) } else { p.addLine(to: pt) }
  }
  p.closeSubpath()
  return p
}

func drawDonut(cx: CGFloat, cy: CGFloat, outerR: CGFloat, holeR: CGFloat, style: DonutStyle, phase: CGFloat, withShadow: Bool = true) {
  // 甜甜圈麵團環
  let doughPath = CGMutablePath()
  doughPath.addEllipse(in: CGRect(x: cx - outerR, y: cy - outerR, width: outerR * 2, height: outerR * 2))
  doughPath.addEllipse(in: CGRect(x: cx - holeR, y: cy - holeR, width: holeR * 2, height: holeR * 2))

  if withShadow {
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -14), blur: 26, color: rgba(98, 42, 58, 0.34))
    ctx.setFillColor(rgba(232, 168, 102))
    ctx.addPath(doughPath)
    ctx.fillPath(using: .evenOdd)
    ctx.restoreGState()
  }

  // 麵團立體漸層
  ctx.saveGState()
  ctx.addPath(doughPath)
  ctx.clip(using: .evenOdd)
  if let doughGrad = CGGradient(
    colorsSpace: colorSpace,
    colors: [rgba(248, 206, 146), rgba(226, 158, 88), rgba(188, 114, 54)] as CFArray,
    locations: [0.0, 0.62, 1.0]
  ) {
    ctx.drawRadialGradient(
      doughGrad,
      startCenter: CGPoint(x: cx - outerR * 0.22, y: cy - outerR * 0.25),
      startRadius: holeR * 0.6,
      endCenter: CGPoint(x: cx, y: cy),
      endRadius: outerR * 1.05,
      options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
    )
  }
  // 麵團內孔邊緣柔和立體暗影
  ctx.setStrokeColor(rgba(155, 88, 38, 0.35))
  ctx.setLineWidth(10)
  ctx.strokeEllipse(in: CGRect(x: cx - holeR, y: cy - holeR, width: holeR * 2, height: holeR * 2))
  ctx.restoreGState()

  // 波浪糖霜層
  let glazePath = makeWavyRingPath(cx: cx, cy: cy, outerR: outerR * 0.91, innerR: holeR * 1.12, waves: 12, amp: 10, phase: phase)
  ctx.saveGState()
  ctx.setShadow(offset: CGSize(width: 0, height: -4), blur: 8, color: rgba(88, 30, 48, 0.26))
  ctx.setFillColor(style.glazeMid)
  ctx.addPath(glazePath)
  ctx.fillPath(using: .evenOdd)
  ctx.restoreGState()

  ctx.saveGState()
  ctx.addPath(glazePath)
  ctx.clip(using: .evenOdd)
  if let glazeGrad = CGGradient(
    colorsSpace: colorSpace,
    colors: [style.glazeLight, style.glazeMid, style.glazeDark] as CFArray,
    locations: [0.0, 0.55, 1.0]
  ) {
    ctx.drawRadialGradient(
      glazeGrad,
      startCenter: CGPoint(x: cx - outerR * 0.28, y: cy - outerR * 0.32),
      startRadius: 15,
      endCenter: CGPoint(x: cx + outerR * 0.1, y: cy + outerR * 0.15),
      endRadius: outerR * 1.02,
      options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
    )
  }

  // 若有焦糖淋醬絲
  if let drizzle = style.drizzleColor {
    ctx.setStrokeColor(drizzle)
    ctx.setLineWidth(10)
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)
    for k in 0..<8 {
      let baseA = CGFloat(k) * (.pi / 4) + 0.18
      let dp = CGMutablePath()
      let r1 = holeR * 1.18
      let r2 = outerR * 0.87
      let p1 = CGPoint(x: cx + cos(baseA - 0.12) * r1, y: cy + sin(baseA - 0.12) * r1)
      let pm = CGPoint(x: cx + cos(baseA + 0.12) * ((r1 + r2) * 0.5), y: cy + sin(baseA + 0.12) * ((r1 + r2) * 0.5))
      let p2 = CGPoint(x: cx + cos(baseA - 0.05) * r2, y: cy + sin(baseA - 0.05) * r2)
      dp.move(to: p1)
      dp.addQuadCurve(to: p2, control: pm)
      ctx.addPath(dp)
      ctx.strokePath()
    }
  }

  // 糖霜光澤高光弧線
  let glossR = (outerR * 0.91 + holeR * 1.12) * 0.52
  ctx.setStrokeColor(rgba(255, 255, 255, 0.42))
  ctx.setLineWidth(18)
  ctx.setLineCap(.round)
  ctx.addArc(center: CGPoint(x: cx, y: cy), radius: glossR, startAngle: -.pi * 0.82, endAngle: -.pi * 0.28, clockwise: false)
  ctx.strokePath()
  ctx.setStrokeColor(rgba(255, 255, 255, 0.26))
  ctx.setLineWidth(10)
  ctx.addArc(center: CGPoint(x: cx, y: cy), radius: glossR, startAngle: .pi * 0.22, endAngle: .pi * 0.45, clockwise: false)
  ctx.strokePath()

  // 彩色糖珠（Sprinkles）
  for (ang, ratio, rot, col) in style.sprinkles {
    let r = holeR * 1.18 + (outerR * 0.84 - holeR * 1.18) * ratio
    let sx = cx + cos(ang) * r
    let sy = cy + sin(ang) * r
    ctx.saveGState()
    ctx.translateBy(x: sx, y: sy)
    ctx.rotate(by: rot)
    ctx.setShadow(offset: CGSize(width: 0, height: -2), blur: 3, color: rgba(60, 20, 35, 0.25))
    let sp = roundedRectPath(CGRect(x: -13, y: -5, width: 26, height: 10), radius: 5)
    ctx.setFillColor(col)
    ctx.addPath(sp)
    ctx.fillPath()
    ctx.restoreGState()
  }

  ctx.restoreGState()
}

// ---------------------------------------------------------------- 繪製周圍甜點元素
drawCoffeeCup(cx: 230, cy: 238)
drawCoffeeBean(cx: 152, cy: 332, angle: 0.45)
drawCoffeeBean(cx: 336, cy: 178, angle: -0.6)

drawLollipop(cx: 792, cy: 235, radius: 74, angle: 0.46, mainColor: rgba(255, 118, 168), swirlColor: rgba(255, 248, 252, 0.94))
drawLollipop(cx: 222, cy: 775, radius: 70, angle: -2.42, mainColor: rgba(132, 224, 208), swirlColor: rgba(255, 252, 244, 0.94))

drawCandy(cx: 790, cy: 765, angle: -0.45, bodyColor1: rgba(255, 214, 102), bodyColor2: rgba(255, 164, 72), stripeColor: rgba(255, 250, 232, 0.85))
drawCandy(cx: 678, cy: 836, angle: 0.32, bodyColor1: rgba(154, 198, 255), bodyColor2: rgba(118, 148, 255), stripeColor: rgba(255, 255, 255, 0.82))
drawCandy(cx: 365, cy: 842, angle: -0.25, bodyColor1: rgba(255, 162, 212), bodyColor2: rgba(235, 104, 178), stripeColor: rgba(255, 248, 252, 0.82))

// ---------------------------------------------------------------- 繪製中央「雙甜甜圈交錯」
let strawberryStyle = DonutStyle(
  glazeLight: rgba(255, 152, 196),
  glazeMid: rgba(255, 92, 154),
  glazeDark: rgba(214, 52, 118),
  drizzleColor: nil,
  sprinkles: [
    (-2.6, 0.48, 0.5, rgba(255, 232, 112)),
    (-2.0, 0.65, -0.4, rgba(138, 236, 218)),
    (-1.35, 0.42, 0.9, rgba(255, 255, 255)),
    (-0.75, 0.56, -0.6, rgba(255, 224, 102)),
    (-0.22, 0.46, 0.4, rgba(164, 214, 255)),
    (0.45, 0.62, -0.8, rgba(255, 255, 255)),
    (1.15, 0.52, 0.3, rgba(255, 226, 108)),
    (1.85, 0.44, -0.5, rgba(156, 238, 206)),
    (2.45, 0.64, 0.7, rgba(214, 178, 255)),
    (3.0, 0.42, -0.3, rgba(255, 255, 255)),
  ]
)

let chocoCaramelStyle = DonutStyle(
  glazeLight: rgba(152, 86, 52),
  glazeMid: rgba(102, 50, 28),
  glazeDark: rgba(64, 28, 14),
  drizzleColor: rgba(255, 214, 142, 0.92),
  sprinkles: [
    (-2.7, 0.56, 0.4, rgba(255, 142, 186)),
    (-1.95, 0.42, -0.5, rgba(255, 234, 128)),
    (-1.15, 0.62, 0.8, rgba(255, 250, 240)),
    (-0.4, 0.48, -0.3, rgba(146, 234, 216)),
    (0.35, 0.58, 0.6, rgba(255, 148, 192)),
    (1.05, 0.45, -0.7, rgba(255, 230, 118)),
    (1.75, 0.62, 0.2, rgba(255, 250, 240)),
    (2.55, 0.48, -0.4, rgba(176, 212, 255)),
  ]
)

let leftCx: CGFloat = 416, leftCy: CGFloat = 512
let rightCx: CGFloat = 608, rightCy: CGFloat = 512
let outerR: CGFloat = 194, holeR: CGFloat = 104

// 第 1 層：完整左邊草莓甜甜圈
drawDonut(cx: leftCx, cy: leftCy, outerR: outerR, holeR: holeR, style: strawberryStyle, phase: 0.3, withShadow: true)

// 第 2 層：完整右邊巧克力焦糖甜甜圈（底部自然壓在左甜甜圈上方）
drawDonut(cx: rightCx, cy: rightCy, outerR: outerR, holeR: holeR, style: chocoCaramelStyle, phase: 1.4, withShadow: true)

// 第 3 層：將左甜甜圈「上半部交會處」重新蓋在右甜甜圈之上，形成無接縫的雙環交錯！
ctx.saveGState()
ctx.clip(to: CGRect(x: 410, y: 260, width: 220, height: 252))
drawDonut(cx: leftCx, cy: leftCy, outerR: outerR, holeR: holeR, style: strawberryStyle, phase: 0.3, withShadow: false)
ctx.restoreGState()

// ---------------------------------------------------------------- 7. 圓角內框微光收邊
ctx.restoreGState() // 離開 iconPath clip
ctx.saveGState()
ctx.setStrokeColor(rgba(255, 255, 255, 0.68))
ctx.setLineWidth(6)
ctx.addPath(roundedRectPath(iconRect.insetBy(dx: 3, dy: 3), radius: 193))
ctx.strokePath()
ctx.restoreGState()

guard let cgImage = ctx.makeImage() else {
  fputs("Failed to make CGImage\n", stderr)
  exit(1)
}

let outURL = URL(fileURLWithPath: outPath)
guard let dest = CGImageDestinationCreateWithURL(outURL as CFURL, UTType.png.identifier as CFString, 1, nil) else {
  fputs("Failed to create PNG destination: \(outPath)\n", stderr)
  exit(1)
}
CGImageDestinationAddImage(dest, cgImage, nil)
if !CGImageDestinationFinalize(dest) {
  fputs("Failed to write PNG: \(outPath)\n", stderr)
  exit(1)
}
print("RENDERED_PNG:", outPath)
