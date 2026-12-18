// Bundled open-licence fonts (SIL OFL / Apache) used by the lettering tool.
import roboto from '@fontsource/roboto/files/roboto-latin-700-normal.woff?url';
import robotoBlack from '@fontsource/roboto/files/roboto-latin-900-normal.woff?url';
import oswald from '@fontsource/oswald/files/oswald-latin-600-normal.woff?url';
import bebas from '@fontsource/bebas-neue/files/bebas-neue-latin-400-normal.woff?url';
import playfair from '@fontsource/playfair-display/files/playfair-display-latin-700-normal.woff?url';
import alfa from '@fontsource/alfa-slab-one/files/alfa-slab-one-latin-400-normal.woff?url';
import pacifico from '@fontsource/pacifico/files/pacifico-latin-400-normal.woff?url';
import dancing from '@fontsource/dancing-script/files/dancing-script-latin-700-normal.woff?url';
import { registerFont } from './core/text';

export function registerBuiltinFonts() {
  registerFont({ id: 'roboto-bold', name: 'Block (Roboto Bold)', url: roboto, min: 6, max: 60 });
  registerFont({ id: 'roboto-black', name: 'Heavy Block (Roboto Black)', url: robotoBlack, min: 8, max: 80 });
  registerFont({ id: 'oswald', name: 'Condensed (Oswald)', url: oswald, min: 8, max: 70 });
  registerFont({ id: 'bebas', name: 'Tall Caps (Bebas Neue)', url: bebas, min: 8, max: 80 });
  registerFont({ id: 'playfair', name: 'Serif (Playfair Display)', url: playfair, min: 10, max: 80 });
  registerFont({ id: 'alfa', name: 'Slab (Alfa Slab One)', url: alfa, min: 10, max: 90 });
  registerFont({ id: 'pacifico', name: 'Brush Script (Pacifico)', url: pacifico, min: 12, max: 90 });
  registerFont({ id: 'dancing', name: 'Script (Dancing Script)', url: dancing, min: 12, max: 90 });
}
