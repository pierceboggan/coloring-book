import XCTest
import PencilKit
@testable import ColoringBook

@MainActor
final class ColoringCanvasTests: XCTestCase {
    func testAccessibleStrokeUsesCanvasCoordinatesAndHistory() {
        let model = ColoringCanvasViewModel()
        model.canvasView.frame = CGRect(x: 0, y: 0, width: 201, height: 101)
        model.selectedColor = .red
        model.strokeWidth = 12
        XCTAssertFalse(model.canUndo)

        model.addAccessibleStroke(start: CGPoint(x: 0.25, y: 0), end: CGPoint(x: 1, y: 0.5))
        let stroke = model.canvasView.drawing.strokes[0]
        XCTAssertEqual(stroke.path[0].location, CGPoint(x: 50, y: 0))
        XCTAssertEqual(stroke.path[1].location, CGPoint(x: 200, y: 50))
        XCTAssertEqual(stroke.ink.color, .red)
        XCTAssertEqual(stroke.path[0].size, CGSize(width: 12, height: 12))

        model.undo()
        XCTAssertTrue(model.canvasView.drawing.strokes.isEmpty)
        model.redo()
        XCTAssertEqual(model.canvasView.drawing.strokes.count, 1)
        model.clearCanvas()
        XCTAssertTrue(model.canvasView.drawing.strokes.isEmpty)
        model.undo()
        XCTAssertEqual(model.canvasView.drawing.strokes.count, 1)
        model.resetCanvasForNewPage()
        XCTAssertFalse(model.canUndo)
        XCTAssertFalse(model.canRedo)
    }

    func testAccessibleStrokeRequiresLayoutAndClampsPositions() {
        let model = ColoringCanvasViewModel()
        model.addAccessibleStroke(start: .zero, end: CGPoint(x: 1, y: 1))
        XCTAssertFalse(model.canUndo)
        model.canvasView.frame = CGRect(x: 0, y: 0, width: 201, height: 101)
        model.addAccessibleStroke(start: CGPoint(x: -1, y: -1), end: CGPoint(x: 2, y: 2))
        let path = model.canvasView.drawing.strokes[0].path
        XCTAssertEqual(path[0].location, .zero)
        XCTAssertEqual(path[1].location, CGPoint(x: 200, y: 100))
    }

    func testDirectStrokeHistoryCanBeUndoneAfterAccessibleStroke() {
        let model = ColoringCanvasViewModel()
        model.canvasView.frame = CGRect(x: 0, y: 0, width: 201, height: 101)
        model.addAccessibleStroke(start: .zero, end: CGPoint(x: 1, y: 1))
        model.canvasViewDidBeginUsingTool(model.canvasView)
        model.canvasView.drawing = PKDrawing()
        model.undo()
        XCTAssertEqual(model.canvasView.drawing.strokes.count, 1)
        model.undo()
        XCTAssertTrue(model.canvasView.drawing.strokes.isEmpty)
    }
}
