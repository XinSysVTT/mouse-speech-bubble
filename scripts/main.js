/**
 * Mouse Speech Bubble
 * Press a hotkey to toggle a speech-bubble pointer that follows your mouse.
 * Broadcast over the socket so every connected client sees it in real time.
 * If your cursor is over a token, the bubble grows a tail pointing at it
 * and the token gets a highlight ring, to indicate "this token is speaking".
 */

const MODULE_ID = "mouse-speech-bubble";
const SOCKET_EVENT = `module.${MODULE_ID}`;

class MouseSpeechBubble {
  static active = false;
  static bubbles = new Map(); // userId -> PIXI.Graphics
  static _lastSent = 0;
  static _throttleMs = 30; // don't flood the socket faster than this
  static _boundMove = null;
  static _boundClick = null;
  static locked = false; // true while the bubble is pinned to a token instead of the mouse
  static lockedTokenId = null;

  /* ---------------------------------- */
  /* Setup                               */
  /* ---------------------------------- */

  static init() {
    game.socket.on(SOCKET_EVENT, this._onSocketMessage.bind(this));

    Hooks.on("canvasReady", () => {
      // Old graphics belong to the previous canvas/stage - drop them.
      this._clearAllBubbles();
      this.locked = false;
      this.lockedTokenId = null;
      if (this.active) this._attachListeners();
    });

    // Keep a locked bubble pinned to its token as the token moves/drags.
    Hooks.on("refreshToken", (token) => {
      if (this.locked && this.lockedTokenId === token.id) this._updateLockedRender();
    });
  }

  static registerKeybinding() {
    game.keybindings.register(MODULE_ID, "toggle-bubble", {
      name: "Toggle Speech Bubble",
      hint: "Press to turn your mouse speech-bubble pointer on, press again to turn it off. Visible to all players. (Change this binding here, in Configure Controls.)",
      editable: [{ key: "KeyB", modifiers: ["Alt"] }],
      onDown: () => {
        this.toggle();
        return true;
      },
      restricted: false,
      precedence: CONST.KEYBINDING_PRECEDENCE?.NORMAL ?? 0
    });
  }

  static registerSettings() {
    game.settings.register(MODULE_ID, "bubbleScale", {
      name: "Bubble Size",
      hint: "Scales the speech bubble, its tail, and the token highlight ring. This only affects how bubbles look on your screen.",
      scope: "client",
      config: true,
      type: Number,
      range: { min: 0.5, max: 2.5, step: 0.1 },
      default: 1,
      onChange: () => this._refreshTextStyle()
    });

    game.settings.register(MODULE_ID, "bubbleOpacity", {
      name: "Bubble Opacity",
      hint: "How solid the speech bubble's background fill looks. This only affects how bubbles look on your screen.",
      scope: "client",
      config: true,
      type: Number,
      range: { min: 0.1, max: 1, step: 0.05 },
      default: 0.65
    });
  }

  static get _scale() {
    return game.settings.get(MODULE_ID, "bubbleScale") ?? 1;
  }

  static get _opacity() {
    return game.settings.get(MODULE_ID, "bubbleOpacity") ?? 0.65;
  }

  /* ---------------------------------- */
  /* Toggle                              */
  /* ---------------------------------- */

  static toggle() {
    this.active = !this.active;

    if (this.active) {
      this._attachListeners();
      // ui.notifications?.info("Speech bubble: ON");
    } else {
      this._detachListeners();
      this.locked = false;
      this.lockedTokenId = null;
      this._removeBubble(game.user.id);
      game.socket.emit(SOCKET_EVENT, { type: "hide", userId: game.user.id });
      // ui.notifications?.info("Speech bubble: OFF");
    }
  }

  static _attachListeners() {
    if (!canvas?.stage) return;
    this._boundMove = this._onMove.bind(this);
    this._boundClick = this._onClick.bind(this);
    canvas.stage.on("pointermove", this._boundMove);
    // Capture phase: a token's own interaction manager stops a pointerdown
    // from bubbling back up to the stage once it handles it (e.g. to select
    // itself), so a normal bubble-phase listener here would never fire when
    // clicking directly on a token. Capture runs on the way down, before
    // that happens, so we see every click regardless.
    canvas.stage.addEventListener("pointerdown", this._boundClick, { capture: true });
  }

  static _detachListeners() {
    if (canvas?.stage) {
      if (this._boundMove) canvas.stage.off("pointermove", this._boundMove);
      if (this._boundClick) canvas.stage.removeEventListener("pointerdown", this._boundClick, { capture: true });
    }
    this._boundMove = null;
    this._boundClick = null;
  }

  /* ---------------------------------- */
  /* Mouse tracking                      */
  /* ---------------------------------- */

  static _onMove(event) {
    // While locked onto a token, the bubble ignores the mouse entirely and
    // is instead driven by _updateLockedRender() (see refreshToken hook).
    if (this.locked) return;

    const now = Date.now();
    if (now - this._lastSent < this._throttleMs) return;
    this._lastSent = now;

    const pos = event.data.getLocalPosition(canvas.stage);
    const token = this._findTokenAt(pos.x, pos.y);

    const payload = {
      type: "move",
      userId: game.user.id,
      x: pos.x,
      y: pos.y,
      tokenId: token?.id ?? null,
      color: game.user.color
    };

    this._render(payload);
    game.socket.emit(SOCKET_EVENT, payload);
  }

  /**
   * Click-to-pin: clicking a token locks the bubble to it (it stops following
   * the mouse and tracks the token instead, even if the token is dragged).
   * Clicking the same locked token again, or clicking empty canvas while
   * locked, releases the lock and the bubble resumes following the mouse.
   * Clicking a different token while locked just re-targets the lock.
   */
  static _onClick(event) {
    if (!this.active) return;
    // Only the primary (left) button toggles the lock - right-click/middle-click
    // are used elsewhere by Foundry (context menu, panning) and shouldn't be hijacked.
    if (event.data?.button !== undefined && event.data.button !== 0) return;

    const pos = event.data.getLocalPosition(canvas.stage);
    const token = this._findTokenAt(pos.x, pos.y);

    if (token) {
      if (this.locked && this.lockedTokenId === token.id) {
        this._unlock(event);
      } else {
        this.locked = true;
        this.lockedTokenId = token.id;
        this._updateLockedRender();
      }
    } else if (this.locked) {
      this._unlock(event);
    }
  }

  static _unlock(event) {
    this.locked = false;
    this.lockedTokenId = null;
    // Snap the bubble to the current mouse position right away rather than
    // waiting for the next pointermove event.
    if (event) this._onMove(event);
  }

  /**
   * Re-renders the locked bubble anchored to its token's current position.
   * Called right when a lock is set, and again from the refreshToken hook
   * whenever the locked token moves (e.g. gets dragged).
   */
  static _updateLockedRender() {
    if (!this.locked || !this.lockedTokenId) return;
    const token = canvas.tokens.get(this.lockedTokenId);
    if (!token) {
      this._unlock();
      return;
    }

    const rect = this._getTokenVisualBounds(token) || { x: token.x, y: token.y, width: token.w, height: token.h };
    const payload = {
      type: "move",
      userId: game.user.id,
      x: rect.x + rect.width / 2,
      y: rect.y,
      tokenId: token.id,
      color: game.user.color
    };

    this._render(payload);
    game.socket.emit(SOCKET_EVENT, payload);
  }

  static _findTokenAt(x, y) {
    return canvas.tokens.placeables.find((t) => {
      const b = t.bounds;
      return x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height;
    });
  }

  /**
   * A token's document position (t.x/t.y/t.w/t.h, and therefore t.center) describes its
   * logical grid footprint. In Ember's Vista scenes the visible portrait is drawn
   * somewhere else entirely - larger, and anchored near the ground line - while the
   * footprint stays small and stays put. For those we want the ring/tail anchored to
   * the actual rendered art, so we ask PIXI for the mesh's real bounds.
   *
   * But plenty of ordinary tokens also render art noticeably bigger than their grid
   * square (oversized creature art, Foundry's built-in dynamic token rings, etc.) while
   * staying centered on the same spot. Those aren't Vista-style offsets, and sizing the
   * ring/bubble to that inflated art just looks huge. So we only trust the mesh bounds
   * when its center is meaningfully displaced from the footprint's center; otherwise we
   * return null and let callers fall back to the tight grid footprint.
   */
  static _getTokenVisualBounds(token) {
    const mesh = token?.mesh ?? token?.icon ?? token;
    if (!mesh?.getBounds) return null;

    let global;
    try {
      global = mesh.getBounds();
    } catch (err) {
      return null;
    }
    if (!global || !global.width || !global.height) return null;

    const topLeft = canvas.stage.toLocal({ x: global.x, y: global.y });
    const bottomRight = canvas.stage.toLocal({ x: global.x + global.width, y: global.y + global.height });

    const visual = {
      x: topLeft.x,
      y: topLeft.y,
      width: bottomRight.x - topLeft.x,
      height: bottomRight.y - topLeft.y
    };

    const footprint = { x: token.x, y: token.y, width: token.w, height: token.h };
    const fcx = footprint.x + footprint.width / 2;
    const fcy = footprint.y + footprint.height / 2;
    const vcx = visual.x + visual.width / 2;
    const vcy = visual.y + visual.height / 2;
    const centerOffset = Math.hypot(vcx - fcx, vcy - fcy);

    // Displacement must be at least ~40% of a grid square to count as "offset" -
    // ordinary art scaling keeps the center roughly put; Vista-style portraits don't.
    const offsetThreshold = Math.max(footprint.width, footprint.height) * 0.4;

    return centerOffset > offsetThreshold ? visual : null;
  }

  /**
   * Finds the point on a rectangle's edge closest to (px, py). If (px, py) is
   * already outside the rect, that's just the usual clamp. If it's inside
   * (the normal case, since we only have a token at all when the cursor is
   * hovering over it) we instead measure the distance to each of the four
   * edges and snap to the nearest one, so the tail points at the edge of the
   * token closest to the mouse rather than dead center.
   */
  static _closestEdgePoint(px, py, rect) {
    const left = rect.x;
    const right = rect.x + rect.width;
    const top = rect.y;
    const bottom = rect.y + rect.height;

    const cx = Math.max(left, Math.min(px, right));
    const cy = Math.max(top, Math.min(py, bottom));

    // Point was outside the rect - figure out which side of the box it's outside of.
    if (cx !== px || cy !== py) {
      let side;
      if (px < left) side = "left";
      else if (px > right) side = "right";
      else if (py < top) side = "top";
      else side = "bottom";
      return { x: cx, y: cy, side };
    }

    // Point is inside - snap to whichever edge is nearest.
    const distLeft = px - left;
    const distRight = right - px;
    const distTop = py - top;
    const distBottom = bottom - py;
    const minDist = Math.min(distLeft, distRight, distTop, distBottom);

    if (minDist === distLeft) return { x: left, y: cy, side: "left" };
    if (minDist === distRight) return { x: right, y: cy, side: "right" };
    if (minDist === distTop) return { x: cx, y: top, side: "top" };
    return { x: cx, y: bottom, side: "bottom" };
  }

  /* ---------------------------------- */
  /* Socket handling                     */
  /* ---------------------------------- */

  static _onSocketMessage(payload) {
    if (!payload || payload.userId === game.user.id) return;

    if (payload.type === "hide") {
      this._removeBubble(payload.userId);
    } else if (payload.type === "move") {
      this._render(payload);
    }
  }

  /* ---------------------------------- */
  /* Rendering                           */
  /* ---------------------------------- */

  static get _textStyle() {
    if (!this.__textStyle) {
      this.__textStyle = new PIXI.TextStyle({
        fontFamily: "Signika, sans-serif",
        fontSize: 16,
        fill: 0xffffff,
        align: "center",
        stroke: 0x000000,
        strokeThickness: 3
      });
    }
    return this.__textStyle;
  }

  // Called when the size setting changes so already-cached text re-measures at the new font size.
  static _refreshTextStyle() {
    const scale = this._scale;
    this._textStyle.fontSize = Math.round(16 * scale);
    this._textStyle.strokeThickness = Math.max(1, Math.round(3 * scale));
  }

  static _render({ userId, x, y, tokenId, color }) {
    if (!canvas?.controls) return;

    let g = this.bubbles.get(userId);
    if (!g) {
      g = new PIXI.Graphics();
      g.nameText = new PIXI.Text("", this._textStyle);
      g.nameText.anchor.set(0.5);
      g.addChild(g.nameText);
      canvas.controls.addChild(g);
      this.bubbles.set(userId, g);
    }
    g.clear();

    const token = tokenId ? canvas.tokens.get(tokenId) : null;
    const tint = Color.from(color ?? "#ffffff");
    const name = token ? (token.name || token.document?.name || "") : "";
    const scale = this._scale;
    const opacity = this._opacity;

    // Base bubble size, grown to fit the token's name when there is one.
    const paddingX = 16 * scale;
    const paddingY = 12 * scale;
    let w = 46 * scale;
    let h = 30 * scale;

    if (name) {
      g.nameText.text = name;
      g.nameText.visible = true;
      w = Math.max(w, g.nameText.width + paddingX * 2);
      h = Math.max(h, g.nameText.height + paddingY * 2);
    } else {
      g.nameText.visible = false;
    }

    const offset = 14 * scale;
    const lineWidth = Math.max(1, 2 * scale);

    // Use the token's actual rendered bounds when we can get them - this is what keeps
    // the tail and ring accurate in scenes (like Ember's Vistas) where the visible art
    // doesn't sit directly on top of the token's logical grid footprint.
    const visualBounds = token ? this._getTokenVisualBounds(token) : null;
    const tokenRect = visualBounds || (token ? { x: token.x, y: token.y, width: token.w, height: token.h } : null);
    const edge = tokenRect ? this._closestEdgePoint(x, y, tokenRect) : null;

    // If we're pointing at the token's left edge, flip the whole bubble onto the left
    // side of the cursor instead of the default right side, so it doesn't stretch across
    // the token to reach it.
    const flip = edge?.side === "left";

    const bx = flip ? x - offset - w : x + offset;
    const by = y - h - offset;

    // Bubble body
    g.lineStyle(lineWidth, tint, 1);
    g.beginFill(0x000000, opacity);
    g.drawRoundedRect(bx, by, w, h, 8 * scale);
    g.endFill();

    if (name) {
      g.nameText.position.set(bx + w / 2, by + h / 2);
    }

    // Tail: points at the edge of the hovered token closest to the mouse, otherwise the cursor.
    const tailTargetX = edge ? edge.x : x;
    const tailTargetY = edge ? edge.y : y + 10 * scale;

    // The tail's base sits near whichever side of the bubble is closest to the cursor,
    // so it mirrors along with the bubble when flipped.
    const tailBaseX = flip ? bx + w - 12 * scale : bx + 12 * scale;
    const tailBaseSpan = flip ? -10 * scale : 10 * scale;
    const tailBaseY = by + h;

    g.lineStyle(lineWidth, tint, 1);
    g.beginFill(0x000000, opacity);
    g.moveTo(tailBaseX, tailBaseY);
    g.lineTo(tailBaseX + tailBaseSpan, tailBaseY);
    g.lineTo(tailTargetX, tailTargetY);
    g.closePath();
    g.endFill();

    // Highlight ring on the "speaking" token.
    if (token) {
      const ringPad = 3 * scale;
      g.lineStyle(Math.max(1, 3 * scale), tint, 0.9);
      if (visualBounds) {
        g.drawRoundedRect(
          visualBounds.x - ringPad,
          visualBounds.y - ringPad,
          visualBounds.width + ringPad * 2,
          visualBounds.height + ringPad * 2,
          6
        );
      } else {
        g.drawRoundedRect(token.x - ringPad, token.y - ringPad, token.w + ringPad * 2, token.h + ringPad * 2, 6);
      }
    }
  }

  static _removeBubble(userId) {
    const g = this.bubbles.get(userId);
    if (g) {
      g.destroy({ children: true });
      this.bubbles.delete(userId);
    }
  }

  static _clearAllBubbles() {
    for (const g of this.bubbles.values()) g.destroy({ children: true });
    this.bubbles.clear();
  }
}

Hooks.once("init", () => {
  MouseSpeechBubble.registerKeybinding();
  MouseSpeechBubble.registerSettings();
});

Hooks.once("ready", () => {
  MouseSpeechBubble.init();
  MouseSpeechBubble._refreshTextStyle();
});
