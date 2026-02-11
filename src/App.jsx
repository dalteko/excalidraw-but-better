import { useState, useRef, useEffect, useCallback } from 'react';

function detectGesture(points) {
  if (points.length < 5) {
    return { 
      type: 'line', 
      bounds: getBounds(points),
      start: points[0] || { x: 0, y: 0 },
      end: points[points.length - 1] || { x: 0, y: 0 },
    };
  }
  
  const first = points[0];
  const last = points[points.length - 1];
  const bounds = getBounds(points);
  
  const directDistance = Math.sqrt(
    Math.pow(last.x - first.x, 2) + Math.pow(last.y - first.y, 2)
  );
  
  let pathLength = 0;
  for (let i = 1; i < points.length; i++) {
    pathLength += Math.sqrt(
      Math.pow(points[i].x - points[i-1].x, 2) + 
      Math.pow(points[i].y - points[i-1].y, 2)
    );
  }
  
  const directness = pathLength > 0 ? directDistance / pathLength : 1;
  const aspectRatio = Math.min(bounds.width, bounds.height) / Math.max(bounds.width, bounds.height, 1);
  const isLine = directness > 0.75 || aspectRatio < 0.15;
  
  return {
    type: isLine ? 'line' : 'corner',
    bounds,
    start: first,
    end: last,
  };
}

function getBounds(points) {
  if (!points.length) return { minX: 0, maxX: 0, minY: 0, maxY: 0, width: 0, height: 0 };
  
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  points.forEach(p => {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  });
  
  return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
}

function getOptionsForGesture(gestureType) {
  if (gestureType === 'corner') {
    return [
      { type: 'rectangle', key: '1', icon: '▢' },
      { type: 'circle', key: '2', icon: '○' },
      { type: 'triangle', key: '3', icon: '△' },
    ];
  } else {
    return [
      { type: 'line', key: '1', icon: '—' },
      { type: 'arrow', key: '2', icon: '→' },
      { type: 'doubleArrow', key: '3', icon: '↔' },
    ];
  }
}

function PreviewShape({ type, bounds, start, end, isHeld }) {
  const style = { position: 'absolute', pointerEvents: 'none', transition: isHeld ? 'none' : 'all 0.15s ease-out' };
  const alpha = isHeld ? 0.35 : 0.2;
  const previewFill = `rgba(59, 130, 246, ${alpha})`;
  const previewStroke = `rgba(59, 130, 246, ${isHeld ? 0.9 : 0.6})`;
  const strokeWidth = isHeld ? 3 : 2;
  
  const padding = 8;
  const displayBounds = {
    minX: bounds.minX - padding,
    minY: bounds.minY - padding,
    width: Math.max(bounds.width + padding * 2, 50),
    height: Math.max(bounds.height + padding * 2, 50),
  };

  if (type === 'line' || type === 'arrow' || type === 'doubleArrow') {
    const linePadding = 30;
    const minX = Math.min(start.x, end.x) - linePadding;
    const minY = Math.min(start.y, end.y) - linePadding;
    const width = Math.abs(end.x - start.x) + linePadding * 2 || 60;
    const height = Math.abs(end.y - start.y) + linePadding * 2 || 60;
    const x1 = start.x - minX;
    const y1 = start.y - minY;
    const x2 = end.x - minX;
    const y2 = end.y - minY;
    
    return (
      <svg style={{ ...style, left: minX, top: minY }} width={width} height={height}>
        <defs>
          <marker id="preview-arrow-end" markerWidth="12" markerHeight="12" refX="10" refY="4" orient="auto">
            <path d="M0,0 L0,8 L10,4 z" fill={previewStroke} />
          </marker>
          <marker id="preview-arrow-start" markerWidth="12" markerHeight="12" refX="0" refY="4" orient="auto">
            <path d="M10,0 L10,8 L0,4 z" fill={previewStroke} />
          </marker>
        </defs>
        <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={previewStroke} strokeWidth={strokeWidth} strokeLinecap="round"
          markerEnd={type !== 'line' ? 'url(#preview-arrow-end)' : undefined}
          markerStart={type === 'doubleArrow' ? 'url(#preview-arrow-start)' : undefined}
        />
      </svg>
    );
  }
  
  if (type === 'rectangle') {
    return <div style={{ ...style, left: displayBounds.minX, top: displayBounds.minY, width: displayBounds.width, height: displayBounds.height, backgroundColor: previewFill, border: `${strokeWidth}px solid ${previewStroke}`, borderRadius: 6 }} />;
  }
  
  if (type === 'circle') {
    const size = Math.max(displayBounds.width, displayBounds.height);
    const centerX = bounds.minX + bounds.width / 2;
    const centerY = bounds.minY + bounds.height / 2;
    return <div style={{ ...style, left: centerX - size / 2, top: centerY - size / 2, width: size, height: size, backgroundColor: previewFill, border: `${strokeWidth}px solid ${previewStroke}`, borderRadius: '50%' }} />;
  }
  
  if (type === 'triangle') {
    const { width, height } = displayBounds;
    return (
      <svg style={{ ...style, left: displayBounds.minX, top: displayBounds.minY }} width={width} height={height}>
        <polygon points={`${width/2},4 ${width-4},${height-4} 4,${height-4}`} fill={previewFill} stroke={previewStroke} strokeWidth={strokeWidth} strokeLinejoin="round" />
      </svg>
    );
  }
  
  return null;
}

function ShapeRenderer({ shape, isSelected, onDoubleClick, onSelect }) {
  const baseStyle = { position: 'absolute', cursor: 'pointer' };
  const selectedStyle = isSelected ? { filter: 'drop-shadow(0 0 6px rgba(59, 130, 246, 0.9))' } : {};

  if (shape.type === 'line' || shape.type === 'arrow' || shape.type === 'doubleArrow') {
    const { start, end } = shape;
    const padding = 30;
    const minX = Math.min(start.x, end.x) - padding;
    const minY = Math.min(start.y, end.y) - padding;
    const width = Math.abs(end.x - start.x) + padding * 2 || 60;
    const height = Math.abs(end.y - start.y) + padding * 2 || 60;
    const x1 = start.x - minX;
    const y1 = start.y - minY;
    const x2 = end.x - minX;
    const y2 = end.y - minY;
    
    return (
      <svg style={{ ...baseStyle, left: minX, top: minY, ...selectedStyle }} width={width} height={height}
        onClick={(e) => { e.stopPropagation(); onSelect(); }} onDoubleClick={onDoubleClick}>
        <defs>
          <marker id={`arrow-${shape.id}`} markerWidth="12" markerHeight="12" refX="10" refY="4" orient="auto">
            <path d="M0,0 L0,8 L10,4 z" fill="#1e293b" />
          </marker>
          <marker id={`arrow-start-${shape.id}`} markerWidth="12" markerHeight="12" refX="0" refY="4" orient="auto">
            <path d="M10,0 L10,8 L0,4 z" fill="#1e293b" />
          </marker>
        </defs>
        <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#1e293b" strokeWidth="2" strokeLinecap="round"
          markerEnd={shape.type !== 'line' ? `url(#arrow-${shape.id})` : undefined}
          markerStart={shape.type === 'doubleArrow' ? `url(#arrow-start-${shape.id})` : undefined}
        />
      </svg>
    );
  }
  
  if (shape.type === 'rectangle') {
    return (
      <div style={{ ...baseStyle, left: shape.bounds.minX, top: shape.bounds.minY, width: shape.bounds.width, height: shape.bounds.height, border: '2px solid #1e293b', borderRadius: 6, backgroundColor: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 8, boxSizing: 'border-box', overflow: 'hidden', ...selectedStyle }}
        onClick={(e) => { e.stopPropagation(); onSelect(); }} onDoubleClick={onDoubleClick}>
        {shape.text && <span style={{ fontSize: Math.max(Math.min(shape.bounds.height * 0.25, 20), 12), color: '#1e293b', textAlign: 'center', wordWrap: 'break-word', overflowWrap: 'break-word', lineHeight: 1.3, width: '100%' }}>{shape.text}</span>}
      </div>
    );
  }
  
  if (shape.type === 'circle') {
    return (
      <div style={{ ...baseStyle, left: shape.bounds.minX, top: shape.bounds.minY, width: shape.bounds.width, height: shape.bounds.height, border: '2px solid #1e293b', borderRadius: '50%', backgroundColor: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '15%', boxSizing: 'border-box', overflow: 'hidden', ...selectedStyle }}
        onClick={(e) => { e.stopPropagation(); onSelect(); }} onDoubleClick={onDoubleClick}>
        {shape.text && <span style={{ fontSize: Math.max(Math.min(shape.bounds.height * 0.18, 18), 11), color: '#1e293b', textAlign: 'center', wordWrap: 'break-word', overflowWrap: 'break-word', lineHeight: 1.3, width: '100%' }}>{shape.text}</span>}
      </div>
    );
  }
  
  if (shape.type === 'triangle') {
    const { minX, minY, width, height } = shape.bounds;
    return (
      <svg style={{ ...baseStyle, left: minX, top: minY, ...selectedStyle }} width={width} height={height}
        onClick={(e) => { e.stopPropagation(); onSelect(); }} onDoubleClick={onDoubleClick}>
        <polygon points={`${width/2},4 ${width-4},${height-4} 4,${height-4}`} fill="white" stroke="#1e293b" strokeWidth="2" strokeLinejoin="round" />
        {shape.text && (
          <foreignObject x={width * 0.15} y={height * 0.4} width={width * 0.7} height={height * 0.5}>
            <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', fontSize: Math.max(Math.min(height * 0.15, 16), 10), color: '#1e293b', textAlign: 'center', lineHeight: 1.2, wordWrap: 'break-word' }}>{shape.text}</div>
          </foreignObject>
        )}
      </svg>
    );
  }
  
  if (shape.type === 'text') {
    return (
      <div style={{ ...baseStyle, left: shape.x, top: shape.y, fontSize: 18, color: '#1e293b', ...selectedStyle }}
        onClick={(e) => { e.stopPropagation(); onSelect(); }} onDoubleClick={onDoubleClick}>{shape.text}</div>
    );
  }
  
  return null;
}

function SelectionHandles({ shape }) {
  const handleStyle = { position: 'absolute', width: 10, height: 10, backgroundColor: 'white', border: '2px solid #3b82f6', borderRadius: 2, pointerEvents: 'none' };
  
  if (shape.type === 'line' || shape.type === 'arrow' || shape.type === 'doubleArrow') {
    return (
      <>
        <div style={{ ...handleStyle, left: shape.start.x - 5, top: shape.start.y - 5, borderRadius: '50%' }} />
        <div style={{ ...handleStyle, left: shape.end.x - 5, top: shape.end.y - 5, borderRadius: '50%' }} />
      </>
    );
  }
  
  if (shape.bounds) {
    const { minX, minY, width, height } = shape.bounds;
    return (
      <>
        <div style={{ position: 'absolute', left: minX - 2, top: minY - 2, width: width + 4, height: height + 4, border: '2px solid #3b82f6', borderRadius: shape.type === 'circle' ? '50%' : 4, pointerEvents: 'none' }} />
        <div style={{ ...handleStyle, left: minX - 5, top: minY - 5 }} />
        <div style={{ ...handleStyle, left: minX + width - 5, top: minY - 5 }} />
        <div style={{ ...handleStyle, left: minX - 5, top: minY + height - 5 }} />
        <div style={{ ...handleStyle, left: minX + width - 5, top: minY + height - 5 }} />
      </>
    );
  }
  return null;
}

function InlineTextEditor({ shape, pan, onSubmit, onCancel }) {
  const [text, setText] = useState(shape.text || '');
  const [showCursor, setShowCursor] = useState(true);
  const inputRef = useRef(null);
  
  useEffect(() => {
    const interval = setInterval(() => setShowCursor(v => !v), 530);
    return () => clearInterval(interval);
  }, []);
  
  useEffect(() => {
    setTimeout(() => inputRef.current?.focus(), 0);
  }, []);
  
  const handleKeyDown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSubmit(text); }
    e.stopPropagation();
  };
  
  const bounds = shape.bounds || { minX: shape.x - 75, minY: shape.y - 30, width: 150, height: 60 };
  const left = bounds.minX + pan.x;
  const top = bounds.minY + pan.y;
  
  return (
    <>
      <input ref={inputRef} type="text" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={handleKeyDown} onBlur={() => onSubmit(text)} style={{ position: 'absolute', left: -9999, opacity: 0 }} />
      <div style={{ position: 'absolute', left, top, width: bounds.width, height: bounds.height, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12, boxSizing: 'border-box', zIndex: 1001, pointerEvents: 'none', border: '2px solid #3b82f6', borderRadius: shape.type === 'circle' ? '50%' : 6, backgroundColor: 'rgba(255,255,255,0.95)' }}>
        <span style={{ fontSize: Math.max(Math.min(bounds.height * 0.25, 20), 14), color: '#1e293b', textAlign: 'center', wordWrap: 'break-word', lineHeight: 1.4 }}>
          {text}<span style={{ display: 'inline-block', width: 2, height: '1.1em', backgroundColor: showCursor ? '#3b82f6' : 'transparent', marginLeft: 1, verticalAlign: 'text-bottom' }} />
        </span>
      </div>
    </>
  );
}

function OptionPicker({ options, heldKey, position, isDrawing }) {
  return (
    <div style={{ position: 'absolute', left: position.x, top: position.y + 16, transform: 'translateX(-50%)', backgroundColor: 'rgba(255, 255, 255, 0.97)', backdropFilter: 'blur(12px)', borderRadius: 12, boxShadow: '0 4px 24px rgba(0,0,0,0.15)', padding: '12px 16px', display: 'flex', gap: 8, zIndex: 1000, pointerEvents: 'none', opacity: isDrawing ? 0.85 : 1 }}>
      {options.map((opt) => {
        const isHeld = heldKey === opt.key;
        return (
          <div key={opt.type} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, padding: '8px 12px', borderRadius: 8, backgroundColor: isHeld ? '#3b82f6' : 'transparent', transform: isHeld ? 'scale(1.1)' : 'scale(1)', transition: 'all 0.1s ease' }}>
            <span style={{ fontSize: 28, color: isHeld ? 'white' : '#374151', lineHeight: 1 }}>{opt.icon}</span>
            <span style={{ fontSize: 11, fontWeight: 700, color: isHeld ? 'white' : '#3b82f6', backgroundColor: isHeld ? 'rgba(255,255,255,0.3)' : 'rgba(59, 130, 246, 0.1)', padding: '2px 6px', borderRadius: 4 }}>{opt.key}</span>
          </div>
        );
      })}
      <div style={{ position: 'absolute', bottom: -20, left: '50%', transform: 'translateX(-50%)', fontSize: 10, color: '#9ca3af', whiteSpace: 'nowrap' }}>hold to preview • release to confirm</div>
    </div>
  );
}

export default function App() {
  const canvasRef = useRef(null);
  const [shapes, setShapes] = useState([]);
  const [currentStroke, setCurrentStroke] = useState([]);
  const [isDrawing, setIsDrawing] = useState(false);
  const [gesture, setGesture] = useState(null);
  const [heldKey, setHeldKey] = useState(null);
  const [selectedShapeId, setSelectedShapeId] = useState(null);
  const [editingText, setEditingText] = useState(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [lastPanPoint, setLastPanPoint] = useState(null);
  const [pickerPosition, setPickerPosition] = useState({ x: 0, y: 0 });
  const [dragAction, setDragAction] = useState(null);
  
  const getCanvasPoint = useCallback((e) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const clientX = e.clientX ?? e.touches?.[0]?.clientX ?? 0;
    const clientY = e.clientY ?? e.touches?.[0]?.clientY ?? 0;
    return { x: clientX - rect.left - pan.x, y: clientY - rect.top - pan.y, screenX: clientX, screenY: clientY };
  }, [pan]);
  
  function distanceToLineSegment(point, start, end) {
    const A = point.x - start.x, B = point.y - start.y, C = end.x - start.x, D = end.y - start.y;
    const dot = A * C + B * D, lenSq = C * C + D * D;
    let param = lenSq !== 0 ? dot / lenSq : -1;
    let xx, yy;
    if (param < 0) { xx = start.x; yy = start.y; }
    else if (param > 1) { xx = end.x; yy = end.y; }
    else { xx = start.x + param * C; yy = start.y + param * D; }
    return Math.sqrt((point.x - xx) ** 2 + (point.y - yy) ** 2);
  }
  
  function getActionAtPoint(shape, point) {
    if (shape.type === 'line' || shape.type === 'arrow' || shape.type === 'doubleArrow') {
      const startDist = Math.sqrt((point.x - shape.start.x) ** 2 + (point.y - shape.start.y) ** 2);
      const endDist = Math.sqrt((point.x - shape.end.x) ** 2 + (point.y - shape.end.y) ** 2);
      if (startDist < 15) return { type: 'endpoint', endpoint: 'start' };
      if (endDist < 15) return { type: 'endpoint', endpoint: 'end' };
      if (distanceToLineSegment(point, shape.start, shape.end) < 15) return { type: 'move' };
      return null;
    }
    
    if (shape.bounds) {
      const { minX, minY, width, height } = shape.bounds;
      const corners = [
        { x: minX, y: minY, cursor: 'nwse-resize', corner: 'nw' },
        { x: minX + width, y: minY, cursor: 'nesw-resize', corner: 'ne' },
        { x: minX, y: minY + height, cursor: 'nesw-resize', corner: 'sw' },
        { x: minX + width, y: minY + height, cursor: 'nwse-resize', corner: 'se' },
      ];
      for (const corner of corners) {
        if (Math.sqrt((point.x - corner.x) ** 2 + (point.y - corner.y) ** 2) < 12) {
          return { type: 'resize', corner: corner.corner, cursor: corner.cursor };
        }
      }
      if (point.x >= minX && point.x <= minX + width && point.y >= minY && point.y <= minY + height) {
        return { type: 'move' };
      }
    }
    return null;
  }
  
  const handlePointerDown = (e) => {
    if (editingText) return;
    if (e.button === 2) { e.preventDefault(); setIsPanning(true); setLastPanPoint({ x: e.clientX, y: e.clientY }); return; }
    if (e.button !== 0) return;
    
    setGesture(null); setHeldKey(null);
    const point = getCanvasPoint(e);
    
    const clickedShape = [...shapes].reverse().find(shape => {
      if (shape.type === 'line' || shape.type === 'arrow' || shape.type === 'doubleArrow') {
        const startDist = Math.sqrt((point.x - shape.start.x) ** 2 + (point.y - shape.start.y) ** 2);
        const endDist = Math.sqrt((point.x - shape.end.x) ** 2 + (point.y - shape.end.y) ** 2);
        if (startDist < 15 || endDist < 15) return true;
        return distanceToLineSegment(point, shape.start, shape.end) < 15;
      }
      if (shape.bounds) {
        const { minX, minY, width, height } = shape.bounds;
        return point.x >= minX - 12 && point.x <= minX + width + 12 && point.y >= minY - 12 && point.y <= minY + height + 12;
      }
      return false;
    });
    
    if (clickedShape) {
      const action = getActionAtPoint(clickedShape, point);
      if (action) {
        setSelectedShapeId(clickedShape.id);
        setDragAction({ ...action, shapeId: clickedShape.id, startPoint: point, startBounds: clickedShape.bounds ? { ...clickedShape.bounds } : null, startStart: clickedShape.start ? { ...clickedShape.start } : null, startEnd: clickedShape.end ? { ...clickedShape.end } : null });
        return;
      }
    }
    
    setIsDrawing(true); setSelectedShapeId(null); setCurrentStroke([point]);
  };
  
  const handlePointerMove = (e) => {
    if (isPanning && lastPanPoint) {
      setPan(p => ({ x: p.x + e.clientX - lastPanPoint.x, y: p.y + e.clientY - lastPanPoint.y }));
      setLastPanPoint({ x: e.clientX, y: e.clientY });
      return;
    }
    
    const point = getCanvasPoint(e);
    
    if (dragAction) {
      const dx = point.x - dragAction.startPoint.x, dy = point.y - dragAction.startPoint.y;
      setShapes(prev => prev.map(shape => {
        if (shape.id !== dragAction.shapeId) return shape;
        
        if (dragAction.type === 'move') {
          if (shape.type === 'line' || shape.type === 'arrow' || shape.type === 'doubleArrow') {
            return { ...shape, start: { x: dragAction.startStart.x + dx, y: dragAction.startStart.y + dy }, end: { x: dragAction.startEnd.x + dx, y: dragAction.startEnd.y + dy } };
          }
          if (shape.bounds) {
            return { ...shape, bounds: { ...shape.bounds, minX: dragAction.startBounds.minX + dx, minY: dragAction.startBounds.minY + dy } };
          }
        }
        
        if (dragAction.type === 'endpoint') {
          if (dragAction.endpoint === 'start') return { ...shape, start: { x: dragAction.startStart.x + dx, y: dragAction.startStart.y + dy } };
          return { ...shape, end: { x: dragAction.startEnd.x + dx, y: dragAction.startEnd.y + dy } };
        }
        
        if (dragAction.type === 'resize' && dragAction.startBounds) {
          const { minX, minY, width, height } = dragAction.startBounds;
          let newBounds = { ...dragAction.startBounds };
          if (dragAction.corner === 'se') { newBounds.width = Math.max(30, width + dx); newBounds.height = Math.max(30, height + dy); }
          else if (dragAction.corner === 'sw') { newBounds.minX = minX + dx; newBounds.width = Math.max(30, width - dx); newBounds.height = Math.max(30, height + dy); }
          else if (dragAction.corner === 'ne') { newBounds.minY = minY + dy; newBounds.width = Math.max(30, width + dx); newBounds.height = Math.max(30, height - dy); }
          else if (dragAction.corner === 'nw') { newBounds.minX = minX + dx; newBounds.minY = minY + dy; newBounds.width = Math.max(30, width - dx); newBounds.height = Math.max(30, height - dy); }
          return { ...shape, bounds: newBounds };
        }
        return shape;
      }));
      return;
    }
    
    if (!isDrawing) return;
    const newStroke = [...currentStroke, point];
    setCurrentStroke(newStroke);
    if (newStroke.length >= 5) {
      setGesture(detectGesture(newStroke));
      setPickerPosition({ x: point.screenX || (point.x + pan.x), y: point.screenY || (point.y + pan.y) });
    }
  };
  
  const handlePointerUp = () => {
    if (isPanning) { setIsPanning(false); setLastPanPoint(null); return; }
    if (dragAction) { setDragAction(null); return; }
    if (!isDrawing) return;
    setIsDrawing(false);
    if (currentStroke.length < 5 || !gesture) { setCurrentStroke([]); setGesture(null); return; }
    const lastPoint = currentStroke[currentStroke.length - 1];
    setPickerPosition({ x: lastPoint.screenX || (lastPoint.x + pan.x), y: lastPoint.screenY || (lastPoint.y + pan.y) });
    setCurrentStroke([]);
  };
  
  const handleDoubleClick = (e) => {
    if (gesture) { setGesture(null); return; }
    const point = getCanvasPoint(e);
    const clickedShape = [...shapes].reverse().find(shape => {
      if (shape.type === 'line' || shape.type === 'arrow' || shape.type === 'doubleArrow') {
        return distanceToLineSegment(point, shape.start, shape.end) < 15;
      }
      if (shape.bounds) {
        return point.x >= shape.bounds.minX && point.x <= shape.bounds.minX + shape.bounds.width && point.y >= shape.bounds.minY && point.y <= shape.bounds.minY + shape.bounds.height;
      }
      return false;
    });
    
    if (clickedShape) { setEditingText(clickedShape); }
    else { setEditingText({ id: 'new-' + Date.now(), type: 'text', x: point.x, y: point.y, text: '', bounds: { minX: point.x - 75, minY: point.y - 30, width: 150, height: 60 } }); }
  };
  
  const confirmShape = useCallback((optionKey) => {
    if (!gesture) return;
    const options = getOptionsForGesture(gesture.type);
    const option = options.find(o => o.key === optionKey);
    if (!option) return;
    
    const padding = 10;
    const bounds = { minX: gesture.bounds.minX - padding, minY: gesture.bounds.minY - padding, width: Math.max(gesture.bounds.width + padding * 2, 60), height: Math.max(gesture.bounds.height + padding * 2, 50) };
    
    if (option.type === 'circle') {
      const size = Math.max(bounds.width, bounds.height);
      const centerX = gesture.bounds.minX + gesture.bounds.width / 2;
      const centerY = gesture.bounds.minY + gesture.bounds.height / 2;
      bounds.minX = centerX - size / 2; bounds.minY = centerY - size / 2; bounds.width = size; bounds.height = size;
    }
    
    setShapes(prev => [...prev, { id: Date.now(), type: option.type, bounds, start: gesture.start, end: gesture.end, text: '' }]);
    setGesture(null); setHeldKey(null);
  }, [gesture]);
  
  const handleTextSubmit = (text) => {
    if (!editingText) return;
    if (editingText.id && !String(editingText.id).startsWith('new-')) {
      setShapes(prev => prev.map(s => s.id === editingText.id ? { ...s, text } : s));
    } else if (text) {
      setShapes(prev => [...prev, { id: Date.now(), type: 'text', x: editingText.x, y: editingText.y, text, bounds: editingText.bounds }]);
    }
    setEditingText(null);
  };
  
  useEffect(() => {
    const handleContextMenu = (e) => e.preventDefault();
    window.addEventListener('contextmenu', handleContextMenu);
    return () => window.removeEventListener('contextmenu', handleContextMenu);
  }, []);
  
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (editingText) return;
      if (gesture) {
        if (e.key === 'Escape') { setGesture(null); setHeldKey(null); return; }
        if (['1', '2', '3', '4'].includes(e.key) && !e.repeat) setHeldKey(e.key);
      } else {
        if ((e.key === 'Delete' || e.key === 'Backspace') && selectedShapeId) {
          setShapes(prev => prev.filter(s => s.id !== selectedShapeId));
          setSelectedShapeId(null);
        }
      }
    };
    const handleKeyUp = (e) => {
      if (editingText) return;
      if (gesture && ['1', '2', '3', '4'].includes(e.key) && heldKey === e.key) {
        confirmShape(e.key);
        setHeldKey(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => { window.removeEventListener('keydown', handleKeyDown); window.removeEventListener('keyup', handleKeyUp); };
  }, [gesture, heldKey, confirmShape, selectedShapeId, editingText]);
  
  const options = gesture ? getOptionsForGesture(gesture.type) : [];
  
  return (
    <div ref={canvasRef} onPointerDown={handlePointerDown} onPointerMove={handlePointerMove} onPointerUp={handlePointerUp} onPointerLeave={handlePointerUp} onDoubleClick={handleDoubleClick}
      style={{ width: '100vw', height: '100vh', backgroundColor: '#f8fafc', overflow: 'hidden', cursor: isPanning ? 'grabbing' : dragAction?.type === 'move' ? 'move' : dragAction?.cursor || (isDrawing ? 'crosshair' : 'default'), position: 'relative', touchAction: 'none', userSelect: 'none' }}>
      
      <svg style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
        <defs>
          <pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse" x={pan.x % 32} y={pan.y % 32}>
            <circle cx="1" cy="1" r="1" fill="#e2e8f0" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#grid)" />
      </svg>
      
      <div style={{ position: 'absolute', top: 0, left: 0, transform: `translate(${pan.x}px, ${pan.y}px)` }}>
        {shapes.map(shape => (
          <ShapeRenderer key={shape.id} shape={shape} isSelected={shape.id === selectedShapeId} onSelect={() => setSelectedShapeId(shape.id)} onDoubleClick={(e) => { e.stopPropagation(); setEditingText(shape); }} />
        ))}
        
        {selectedShapeId && shapes.find(s => s.id === selectedShapeId) && (
          <SelectionHandles shape={shapes.find(s => s.id === selectedShapeId)} />
        )}
        
        {isDrawing && currentStroke.length > 1 && (
          <svg style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none', overflow: 'visible' }}>
            <polyline points={currentStroke.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke="rgba(59, 130, 246, 0.4)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" strokeDasharray="6 4" />
          </svg>
        )}
        
        {gesture && (
          <PreviewShape type={heldKey ? (options.find(o => o.key === heldKey)?.type || options[0]?.type) : options[0]?.type} bounds={gesture.bounds} start={gesture.start} end={gesture.end} isHeld={!!heldKey} />
        )}
      </div>
      
      {gesture && <OptionPicker options={options} heldKey={heldKey} position={pickerPosition} isDrawing={isDrawing} />}
      
      {editingText && <InlineTextEditor shape={editingText} pan={pan} onSubmit={handleTextSubmit} onCancel={() => setEditingText(null)} />}
      
      <div style={{ position: 'absolute', bottom: 20, left: 20, backgroundColor: 'white', padding: '14px 18px', borderRadius: 10, boxShadow: '0 2px 12px rgba(0,0,0,0.08)', fontSize: 13, color: '#64748b', lineHeight: 1.7 }}>
        <div style={{ marginBottom: 6 }}><strong style={{ color: '#1e293b' }}>Straight line</strong><span style={{ color: '#94a3b8' }}> → </span><span>Line • Arrow • Double Arrow</span></div>
        <div style={{ marginBottom: 10 }}><strong style={{ color: '#1e293b' }}>Line + corner</strong><span style={{ color: '#94a3b8' }}> → </span><span>Rectangle • Circle • Triangle</span></div>
        <div style={{ fontSize: 11, color: '#94a3b8' }}>Hold <strong style={{ color: '#3b82f6' }}>1</strong> <strong style={{ color: '#3b82f6' }}>2</strong> <strong style={{ color: '#3b82f6' }}>3</strong> to preview • Release to confirm • <strong>Right-drag</strong> to pan</div>
      </div>
      
      <div style={{ position: 'absolute', bottom: 20, right: 20, backgroundColor: 'rgba(255,255,255,0.8)', padding: '6px 10px', borderRadius: 6, fontSize: 11, color: '#94a3b8', fontFamily: 'monospace' }}>{Math.round(pan.x)}, {Math.round(pan.y)}</div>
    </div>
  );
}
