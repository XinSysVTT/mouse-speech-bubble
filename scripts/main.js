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
  static _throttleMs = 60; 
  static _boundMove = null;

  /* ---------------------------------- */
  /* Setup                               */
  /* ---------------------------------- */

  static init() {
    game.socket.on(SOCKET_EVENT, this._onSocketMessage.bind(this));

    Hooks.on("canvasReady", () => {
      this._clearAllBubbles();
      if (this.active) this._attachListeners();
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
      //ui.notifications?.info("Speech bubble: ON"); // disabled because it can be annoying to see this every time you toggle the bubble on/off
    } else {
      this._detachListeners();
      this._removeBubble(game.user.id);
      game.socket.emit(SOCKET_EVENT, { type: "hide", userId: game.user.id });
      // ui.notifications?.info("Speech bubble: OFF"); // disabled because it can be annoying to see this every time you toggle the bubble on/off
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
    const bx = x + offset;
    const by = y - h - offset;
    const lineWidth = Math.max(1, 2 * scale);

    // Bubble body
    g.lineStyle(lineWidth, tint, 1);
    g.beginFill(0x000000, opacity);
    g.drawRoundedRect(bx, by, w, h, 8 * scale);
    g.endFill();

    if (name) {
      g.nameText.position.set(bx + w / 2, by + h / 2);
    }

    // Tail: points at the hovered token if there is one, otherwise points at the cursor.
    const tailTargetX = token ? token.center.x : x;
    const tailTargetY = token ? token.center.y : y + 10 * scale;
    const tailBaseX = bx + 12 * scale;
    const tailBaseY = by + h;

    g.lineStyle(lineWidth, tint, 1);
    g.beginFill(0x000000, opacity);
    g.moveTo(tailBaseX, tailBaseY);
    g.lineTo(tailBaseX + 10 * scale, tailBaseY);
    g.lineTo(tailTargetX, tailTargetY);
    g.closePath();
    g.endFill();

    // Highlight ring on the "speaking" token.
    if (token) {
      const ringPad = 3 * scale;
      g.lineStyle(Math.max(1, 3 * scale), tint, 0.9);
      g.drawRoundedRect(token.x - ringPad, token.y - ringPad, token.w + ringPad * 2, token.h + ringPad * 2, 6);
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
