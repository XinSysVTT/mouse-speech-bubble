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
  static _throttleMs = 60; // don't flood the socket faster than this
  static _boundMove = null;

  /* ---------------------------------- */
  /* Setup                               */
  /* ---------------------------------- */

  static init() {
    game.socket.on(SOCKET_EVENT, this._onSocketMessage.bind(this));

    Hooks.on("canvasReady", () => {
      // Old graphics belong to the previous canvas/stage - drop them.
      this._clearAllBubbles();
      if (this.active) this._attachListeners();
    });
  }

  static registerKeybinding() {
    game.keybindings.register(MODULE_ID, "toggle-bubble", {
      name: "Toggle Speech Bubble",
      hint: "Press to turn your mouse speech-bubble pointer on, press again to turn it off. Visible to all players.",
      editable: [{ key: "KeyB", modifiers: ["Alt"] }],
      onDown: () => {
        this.toggle();
        return true;
      },
      restricted: false,
      precedence: CONST.KEYBINDING_PRECEDENCE?.NORMAL ?? 0
    });
  }

  /* ---------------------------------- */
  /* Toggle                              */
  /* ---------------------------------- */

  static toggle() {
    this.active = !this.active;

    if (this.active) {
      this._attachListeners();
      ui.notifications?.info("Speech bubble: ON");
    } else {
      this._detachListeners();
      this._removeBubble(game.user.id);
      game.socket.emit(SOCKET_EVENT, { type: "hide", userId: game.user.id });
      ui.notifications?.info("Speech bubble: OFF");
    }
  }

  static _attachListeners() {
    if (!canvas?.stage) return;
    this._boundMove = this._onMove.bind(this);
    canvas.stage.on("pointermove", this._boundMove);
  }

  static _detachListeners() {
    if (canvas?.stage && this._boundMove) {
      canvas.stage.off("pointermove", this._boundMove);
    }
    this._boundMove = null;
  }

  /* ---------------------------------- */
  /* Mouse tracking                      */
  /* ---------------------------------- */

  static _onMove(event) {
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

  static _findTokenAt(x, y) {
    return canvas.tokens.placeables.find((t) => {
      const b = t.bounds;
      return x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height;
    });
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

  static _render({ userId, x, y, tokenId, color }) {
    if (!canvas?.controls) return;

    let g = this.bubbles.get(userId);
    if (!g) {
      g = new PIXI.Graphics();
      canvas.controls.addChild(g);
      this.bubbles.set(userId, g);
    }
    g.clear();

    const token = tokenId ? canvas.tokens.get(tokenId) : null;
    const tint = Color.from(color ?? "#ffffff");

    const w = 46;
    const h = 30;
    const bx = x + 14;
    const by = y - h - 14;

    // Bubble body
    g.lineStyle(2, tint, 1);
    g.beginFill(0x000000, 0.5);
    g.drawRoundedRect(bx, by, w, h, 8);
    g.endFill();

    // Tail: points at the hovered token if there is one, otherwise points at the cursor.
    const tailTargetX = token ? token.center.x : x;
    const tailTargetY = token ? token.center.y : y + 10;
    const tailBaseX = bx + 12;
    const tailBaseY = by + h;

    g.lineStyle(2, tint, 1);
    g.beginFill(0x000000, 0.5);
    g.moveTo(tailBaseX, tailBaseY);
    g.lineTo(tailBaseX + 10, tailBaseY);
    g.lineTo(tailTargetX, tailTargetY);
    g.closePath();
    g.endFill();

    // Highlight ring on the "speaking" token.
    if (token) {
      g.lineStyle(3, tint, 0.9);
      g.drawRoundedRect(token.x - 3, token.y - 3, token.w + 6, token.h + 6, 6);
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
});

Hooks.once("ready", () => {
  MouseSpeechBubble.init();
});
