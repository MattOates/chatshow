// Styles for <chat-show>. Every value comes from the theme tokens (theme.ts), so a design system restyles it by setting those.
import { css } from 'lit';
import { themeStyles } from './theme.js';
import { panelStyles } from './panels.js';

export const elementStyles = [themeStyles, panelStyles, css`
  :host { display: flex; flex-direction: column; height: 100%; min-height: 320px; position: relative;
    font: var(--font-text-md-size)/var(--font-text-md-line-height) var(--font-sans);
    color: var(--color-text-primary); background: var(--color-background-primary); }
  header { display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-bottom: var(--border-width-regular) solid var(--color-border-secondary); }
  .spacer { flex: 1; }
  .hbtn { font: inherit; font-size: var(--font-text-sm-size); display: inline-flex; align-items: center; gap: 6px; cursor: pointer; padding: 4px 10px;
    border-radius: var(--border-radius-full); border: var(--border-width-regular) solid var(--color-border-primary); background: none; color: var(--color-text-secondary); }
  .hbtn:hover, .hbtn[aria-pressed='true'] { background: var(--color-background-secondary); color: var(--color-text-primary); }
  .chip { font-size: var(--font-text-sm-size); padding: 2px 10px; border-radius: var(--border-radius-full); white-space: nowrap;
    border: var(--border-width-regular) solid var(--color-border-primary); background: var(--color-background-secondary); color: var(--color-text-secondary); }
  .dot.ready { background: var(--color-text-success); } .dot.needs-auth, .dot.connecting { background: var(--color-text-warning); }
  .dot.unsupported, .dot.disabled { background: var(--color-text-tertiary); }
  #agent-menu .load { cursor: pointer; } #agent-menu .load:hover { background: var(--color-background-secondary); border-radius: var(--border-radius-sm); }
  .icon { background: none; border: 0; color: var(--color-text-secondary); cursor: pointer; font-size: 1rem; padding: 4px 6px; border-radius: var(--border-radius-sm); }
  .icon:hover { background: var(--color-background-secondary); }
  .messages { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
  .empty { margin: auto; color: var(--color-text-tertiary); }
  .msg { max-width: 85%; overflow-wrap: anywhere; }
  .user { align-self: flex-end; white-space: pre-wrap; background: var(--color-background-secondary); padding: 8px 14px;
    border-radius: var(--border-radius-lg) var(--border-radius-lg) var(--border-radius-sm) var(--border-radius-lg); }
  .assistant { align-self: flex-start; } .assistant > :first-child { margin-top: 0; } .assistant > :last-child { margin-bottom: 0; }
  .assistant pre, .preview { font: var(--font-text-sm-size)/1.45 var(--font-mono); background: var(--color-background-secondary);
    padding: 10px; border-radius: var(--border-radius-sm); overflow-x: auto; white-space: pre-wrap; max-height: 320px; }
  .assistant code { font-family: var(--font-mono); }
  .error { color: var(--color-text-danger); background: var(--color-background-danger); padding: 8px 12px; border-radius: var(--border-radius-md); }
  .reasoning { color: var(--color-text-tertiary); font-size: var(--font-text-sm-size); white-space: pre-wrap; margin-bottom: 8px; }
  .tool { align-self: stretch; font-size: var(--font-text-sm-size); border-left: 2px solid var(--color-border-primary); padding-left: 10px; }
  .tool summary { cursor: pointer; color: var(--color-text-secondary); display: flex; align-items: center; gap: 6px; }
  .tool progress { display: block; width: 100%; height: 4px; margin-top: 4px; accent-color: var(--color-text-info); }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--color-text-tertiary); }
  .dot.running, .dot.working { background: var(--color-text-info); animation: pulse 1s infinite alternate; }
  .dot.input_required { background: var(--color-text-warning); } .dot.done, .dot.completed { background: var(--color-text-success); }
  .dot.error, .dot.failed, .dot.cancelled { background: var(--color-text-danger); }
  @keyframes pulse { to { opacity: 0.3; } }
  .app iframe { width: 100%; height: 320px; border: var(--border-width-regular) solid var(--color-border-secondary); border-radius: var(--border-radius-md); margin-top: 6px; background: var(--color-background-primary); }
  .app iframe[data-fullscreen] { position: absolute; inset: 0; height: 100% !important; z-index: 5; margin: 0; border-radius: 0; }
  .media img { max-width: 100%; border-radius: var(--border-radius-md); margin-top: 6px; }
  .typing { color: var(--color-text-tertiary); letter-spacing: 2px; animation: pulse 0.8s infinite alternate; }
  .composer { position: relative; display: flex; gap: 8px; align-items: flex-end; padding: 12px 14px; border-top: var(--border-width-regular) solid var(--color-border-secondary); }
  textarea { flex: 1; resize: none; font: inherit; color: inherit; background: var(--color-background-secondary); border: var(--border-width-regular) solid var(--color-border-primary);
    border-radius: var(--border-radius-md); padding: 9px 12px; outline: none; }
  textarea:focus, input:focus, select:focus { outline: 2px solid var(--color-ring-primary); outline-offset: -1px; }
  button[part~='button'] { font: inherit; cursor: pointer; padding: 6px 14px; border-radius: var(--border-radius-md); color: var(--color-text-primary);
    background: var(--color-background-secondary); border: var(--border-width-regular) solid var(--color-border-primary); }
  button.primary, .send { background: var(--chatshow-color-accent) !important; color: var(--chatshow-color-on-accent) !important; border-color: transparent !important; }
  .send { width: 38px; height: 38px; padding: 0 !important; border-radius: var(--border-radius-full) !important; }
  .link { background: none; border: 0; color: var(--color-text-info); cursor: pointer; font: inherit; padding: 0; }
  .menu { position: absolute; bottom: 100%; left: 14px; right: 14px; margin: 0; padding: 4px; list-style: none; max-height: 240px; overflow-y: auto;
    background: var(--color-background-primary); border: var(--border-width-regular) solid var(--color-border-primary); border-radius: var(--border-radius-md); box-shadow: var(--shadow-md); }
  .menu li { padding: 6px 10px; border-radius: var(--border-radius-sm); cursor: pointer; } .menu li:hover, .menu li:first-child { background: var(--color-background-secondary); }
  .attached { position: absolute; bottom: 100%; left: 14px; right: 14px; display: flex; flex-wrap: wrap; gap: 4px; }
  .att { display: inline-flex; align-items: center; gap: 4px; }
  .att .x { border: 0; background: none; color: inherit; cursor: pointer; padding: 0 2px; }
  .msg.assistant pre { position: relative; }
  pre > .copy { position: absolute; top: 4px; right: 4px; font: inherit; font-size: var(--font-text-xs-size, 12px); padding: 2px 8px; cursor: pointer;
    border: var(--border-width-regular) solid var(--color-border-secondary); border-radius: var(--border-radius-sm); background: var(--color-background-primary); color: var(--color-text-secondary); opacity: 0; }
  pre:hover > .copy, pre > .copy:focus-visible { opacity: 1; }
  .msg.user .edit { display: block; margin-top: 4px; margin-left: auto; font-size: var(--font-text-xs-size, 12px); color: inherit; opacity: .7; }
  .copy-msg { display: block; margin-top: 4px; font-size: var(--font-text-xs-size, 12px); color: var(--color-text-tertiary); }
  .thumb { height: 40px; max-width: 80px; object-fit: cover; border-radius: var(--border-radius-sm); }
  .msg .files { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
  .attach { cursor: pointer; align-self: center; padding: 4px; }
  .composer.drag { outline: 2px dashed var(--chatshow-color-accent); outline-offset: -4px; }
  .muted { color: var(--color-text-tertiary); }
  .notice { align-self: center; font-size: var(--font-text-sm-size); color: var(--color-text-tertiary); }
  .agent-btn { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; padding: 4px 8px; border-radius: var(--border-radius-sm); position: relative; }
  .agent-btn:hover, .agent-btn:focus-visible { background: var(--color-background-secondary); }
  .tool.nested { margin-left: 16px; }
  .tag { font-size: 0.85em; padding: 0 4px; border: 1px solid currentColor; border-radius: var(--border-radius-sm); }
  .badge { width: 7px; height: 7px; border-radius: 50%; background: var(--color-text-warning); }
  #agent-menu { margin: 0; inset: auto; position: fixed; min-width: 260px; max-width: 360px; padding: 6px; color: var(--color-text-primary);
    background: var(--color-background-primary); border: var(--border-width-regular) solid var(--color-border-primary); border-radius: var(--border-radius-md); box-shadow: var(--shadow-md); }
  #agent-menu h3 { font-size: var(--font-text-sm-size); color: var(--color-text-tertiary); margin: 8px 8px 4px; font-weight: 500; }
  #agent-menu .row { display: flex; align-items: center; gap: 6px; padding-right: 6px; }
  #agent-menu .pick { all: unset; flex: 1; cursor: default; padding: 6px 8px; border-radius: var(--border-radius-sm); display: flex; flex-direction: column; }
  #agent-menu button.pick { cursor: pointer; display: grid; grid-template-columns: 16px 1fr; }
  #agent-menu button.pick small { grid-column: 2; }
  #agent-menu button.pick:hover, #agent-menu button.pick:focus-visible { background: var(--color-background-secondary); }
  .changes { font: var(--font-text-sm-size)/1.5 var(--font-mono); padding-left: 18px; }
  fieldset { border: var(--border-width-regular) solid var(--color-border-primary); border-radius: var(--border-radius-sm); display: flex; flex-direction: column; gap: 6px; }
  fieldset code { font-size: var(--font-text-sm-size); word-break: break-all; }
  .scrim { position: absolute; inset: 0; background: rgb(0 0 0 / 0.35); display: grid; place-items: center; z-index: 10; padding: 16px; }
  .dialog { background: var(--color-background-primary); border-radius: var(--border-radius-lg); box-shadow: var(--shadow-md); padding: 20px; width: min(480px, 100%); max-height: 100%; overflow-y: auto; }
  .dialog h2 { margin: 0 0 8px; font-size: 1.05rem; }
  .dialog form { display: flex; flex-direction: column; gap: 12px; }
  .dialog label { display: flex; flex-direction: column; gap: 4px; } .dialog label.row { flex-direction: row; align-items: center; }
  .dialog input[type='checkbox'] { align-self: flex-start; }
  .dialog input:not([type='checkbox']):not([type='radio']), .dialog select { font: inherit; color: inherit; padding: 7px 10px; border-radius: var(--border-radius-sm);
    background: var(--color-background-secondary); border: var(--border-width-regular) solid var(--color-border-primary); }
  .dialog footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
  .url code { word-break: break-all; font-size: var(--font-text-sm-size); }
`];
