import type { Cognite3DViewer, DataSourceType, PointCloudBackend } from '@cognite/reveal';
import type * as dat from 'dat.gui';

const UPDATE_INTERVAL_MS = 500;

/**
 * Lets the user switch between WebGL2 and WebGPU for point clouds, and shows frame rate and
 * the amount of geometry drawn.
 */
export class RenderStatisticsUi {
  private readonly _viewer: Cognite3DViewer<DataSourceType>;
  private readonly _panel = document.createElement('pre');
  private readonly _backendController: dat.GUIController;
  private readonly _params: { backend: PointCloudBackend; renderContinuously: boolean; showPanel: boolean } = {
    backend: 'webgl2',
    renderContinuously: false,
    showPanel: true
  };

  private readonly _intervalId: number;
  private _intervalStart = performance.now();
  private _frameCount = 0;
  private _cpuTimeMs = 0;

  constructor(viewer: Cognite3DViewer<DataSourceType>, ui: dat.GUI) {
    this._viewer = viewer;

    this._backendController = ui
      .add(this._params, 'backend', ['webgl2', 'webgpu'])
      .name('Point cloud renderer')
      .onChange((backend: PointCloudBackend) => this.setBackend(backend));
    ui.add(this._params, 'showPanel')
      .name('Show statistics')
      .onChange((show: boolean) => (this._panel.style.display = show ? '' : 'none'));
    // The viewer only draws when something changes, so the frame rate says little without this
    ui.add(this._params, 'renderContinuously')
      .name('Render continuously')
      .onChange(() => viewer.requestRedraw());

    Object.assign(this._panel.style, {
      position: 'absolute',
      left: '90px',
      bottom: '0px',
      margin: '0px',
      padding: '6px 10px',
      font: '12px/1.4 monospace',
      color: 'white',
      background: 'rgba(0, 0, 0, 0.7)',
      pointerEvents: 'none'
    });
    document.body.appendChild(this._panel);

    viewer.on('sceneRendered', ({ renderTime }) => {
      this._frameCount++;
      this._cpuTimeMs += renderTime;
      if (this._params.renderContinuously) {
        viewer.requestRedraw();
      }
    });
    this._intervalId = window.setInterval(() => this.updatePanel(), UPDATE_INTERVAL_MS);
    viewer.on('disposed', () => this.dispose());

    if (new URL(window.location.href).searchParams.get('pointCloudBackend') === 'webgpu') {
      this.setBackend('webgpu');
    }
  }

  private async setBackend(backend: PointCloudBackend): Promise<void> {
    try {
      await this._viewer.setPointCloudBackend(backend);
    } catch (error) {
      alert(error instanceof Error ? error.message : error);
    }

    const url = new URL(window.location.href);
    url.searchParams.set('pointCloudBackend', this._viewer.pointCloudBackend);
    window.history.replaceState({}, '', url.toString());
  }

  private updatePanel(): void {
    const now = performance.now();
    const fps = (1000 * this._frameCount) / (now - this._intervalStart);
    const frameTime = this._frameCount > 0 ? `${(this._cpuTimeMs / this._frameCount).toFixed(1)} ms` : '-';
    this._intervalStart = now;
    this._frameCount = 0;
    this._cpuTimeMs = 0;

    // Also picks up that the viewer has gone back to WebGL2 because WebGPU failed
    if (this._params.backend !== this._viewer.pointCloudBackend) {
      this._params.backend = this._viewer.pointCloudBackend;
      this._backendController.updateDisplay();
    }

    const { drawCalls, points, vertices, triangles, lines, webGpu } = this._viewer.renderStatistics;
    const rows: [string, string][] = [
      ['Points with', this._viewer.pointCloudBackend === 'webgpu' ? 'WebGPU' : 'WebGL2'],
      ['FPS', fps > 0 ? fps.toFixed(0) : 'idle'],
      ['Frame CPU', frameTime],
      ['Points', points.toLocaleString()],
      ['Vertices', vertices.toLocaleString()],
      ['Triangles', triangles.toLocaleString()],
      ['Lines', lines.toLocaleString()],
      ['Draw calls', drawCalls.toLocaleString()]
    ];
    if (webGpu !== undefined) {
      rows.push(['By compute', `${webGpu.computePoints.toLocaleString()} points`]);
      rows.push(['Points GPU', webGpu.gpuTimeMs !== undefined ? `${webGpu.gpuTimeMs.toFixed(1)} ms` : '-']);
      rows.push(['Points mem.', `${(webGpu.pointBufferBytes / 1e6).toFixed(1)} MB`]);
    }
    this._panel.textContent = rows.map(([name, value]) => `${name.padEnd(12)}${value}`).join('\n');
  }

  private dispose(): void {
    window.clearInterval(this._intervalId);
    this._panel.remove();
  }
}
