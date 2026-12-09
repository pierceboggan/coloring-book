//
//  ColoringCanvasViewModel.swift
//  ColoringBook
//
//  View model for the coloring canvas
//

import SwiftUI
import PencilKit
import Combine

@MainActor
class ColoringCanvasViewModel: NSObject, ObservableObject, PKCanvasViewDelegate {
    @Published var canvasView = PKCanvasView()
    @Published var selectedColor: UIColor = UIColor(hex: "ef4444")
    @Published var strokeWidth: CGFloat = 6.0
    @Published var selectedTool: PKInkingTool.InkType = .pen
    @Published var showSaveSuccess = false

    @Published private var drawingHistory: [PKDrawing] = []
    @Published private var redoStack: [PKDrawing] = []

    var canUndo: Bool {
        !drawingHistory.isEmpty
    }

    var canRedo: Bool {
        !redoStack.isEmpty
    }

    override init() {
        super.init()
        canvasView.delegate = self
    }

    func canvasViewDidBeginUsingTool(_ canvasView: PKCanvasView) {
        saveDrawingState()
    }

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        objectWillChange.send()
    }

    func addAccessibleStroke(start: CGPoint, end: CGPoint) {
        let size = canvasView.bounds.size
        guard size.width > 0, size.height > 0 else { return }
        let points = [start, end].enumerated().map { index, point in
            PKStrokePoint(
                location: CGPoint(
                    x: min(max(point.x, 0), 1) * (size.width - 1),
                    y: min(max(point.y, 0), 1) * (size.height - 1)
                ),
                timeOffset: Double(index) * 0.1,
                size: CGSize(width: strokeWidth, height: strokeWidth),
                opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2
            )
        }
        let stroke = PKStroke(
            ink: PKInk(selectedTool, color: selectedColor),
            path: PKStrokePath(controlPoints: points, creationDate: Date())
        )
        saveDrawingState()
        canvasView.drawing = PKDrawing(strokes: canvasView.drawing.strokes + [stroke])
    }

    func undo() {
        guard !drawingHistory.isEmpty else { return }

        // Save current state to redo stack
        redoStack.append(canvasView.drawing)

        // Restore previous state
        let previousDrawing = drawingHistory.removeLast()
        canvasView.drawing = previousDrawing
    }

    func redo() {
        guard !redoStack.isEmpty else { return }

        // Save current state to history
        drawingHistory.append(canvasView.drawing)

        // Restore redo state
        let nextDrawing = redoStack.removeLast()
        canvasView.drawing = nextDrawing
    }

    func clearCanvas() {
        saveDrawingState()
        canvasView.drawing = PKDrawing()
        redoStack.removeAll()
    }

    func saveDrawingState() {
        drawingHistory.append(canvasView.drawing)
        // Keep only last 15 states to prevent memory issues
        if drawingHistory.count > 15 {
            drawingHistory.removeFirst()
        }
        redoStack.removeAll()
    }

    func saveArtwork(imageId: String) async {
        // Capture the canvas as an image
        let renderer = UIGraphicsImageRenderer(size: canvasView.bounds.size)
        let image = renderer.image { context in
            // Draw the canvas content
            canvasView.drawing.image(
                from: canvasView.bounds,
                scale: UIScreen.main.scale
            ).draw(at: .zero)
        }

        guard let imageData = image.pngData() else {
            print("❌ Failed to convert artwork to PNG")
            return
        }

        do {
            // Save to Supabase
            _ = try await SupabaseService.shared.saveColoredArtwork(
                imageId: imageId,
                artworkData: imageData
            )

            // Also save to Photos library
            UIImageWriteToSavedPhotosAlbum(image, nil, nil, nil)

            // Show success message
            showSaveSuccess = true
            try? await Task.sleep(nanoseconds: 2_000_000_000) // 2 seconds
            showSaveSuccess = false

            print("✅ Artwork saved successfully")
        } catch {
            print("❌ Failed to save artwork: \(error.localizedDescription)")
        }
    }

    func resetCanvasForNewPage() {
        canvasView.drawing = PKDrawing()
        drawingHistory.removeAll()
        redoStack.removeAll()
    }
}
