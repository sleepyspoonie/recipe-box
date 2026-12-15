# Recipe Box

A home for recipe cards, cookbook pages and clippings: photographed or scanned, tagged, and searchable.
It runs on GitHub Pages. The recipes live in `data/recipes.json` and the pictures in `images/`.
Anyone with the link can browse. Only a device signed in with the GitHub key can add or change recipes.

## One-time setup (about 10 minutes)

### 1. Make the repository
1. On GitHub, click **+** (top right) → **New repository**.
2. Name it something like `recipes`. Set it to **Public** (GitHub Pages on a free account needs a public
   repository, so anyone who has the link can see the recipes). Click **Create repository**.

### 2. Put these files in it
1. On the new repository's page, click **uploading an existing file**.
2. Drag in `index.html`, `app.js`, `styles.css`, `README.md` and the `data` folder.
3. Click **Commit changes**. (There's no `images` folder yet. It's created with the first recipe.)

### 3. Turn on GitHub Pages
1. In the repository, go to **Settings** → **Pages**.
2. Set **Source** to **Deploy from a branch**, pick **main** and **/(root)**, and click **Save**.
3. After a minute or two the page shows the site's address, like
   `https://YOUR-USERNAME.github.io/recipes/`.

### 4. Make the key that lets the site save recipes
1. On GitHub: profile picture → **Settings** → **Developer settings** → **Personal access tokens** →
   **Fine-grained tokens** → **Generate new token**.
2. Name it "Recipe Box", pick an expiration date, and under **Repository access** choose
   **Only select repositories** → your recipe repository.
3. Under **Repository permissions**, set **Contents** to **Read and write**. Click **Generate token** and
   copy it (it starts with `github_pat_`).

### 5. Sign in on each device that will add recipes
Open the site, tap **Sign in**, paste the key and tap **Sign in**. The username and repository fill in by
themselves. The key stays in that browser on that device, so do this once on each phone, tablet or
computer that will add recipes. Whoever adds recipes doesn't need a GitHub account of their own. You can
sign their devices in with your key.

On a phone, use the browser's **Share → Add to Home Screen** to make the site open like an app.

## Adding a recipe

Tap **Add recipe**:

- **Pictures** (required): take a photo or choose files. Add the back of a card or a second page as another
  picture, and use the arrows to put them in order. Big phone photos are shrunk automatically. Each one is
  saved as a large copy for reading and a small one for the lists, as WebP files to keep the repository
  small. Safari (on a Mac, iPhone or iPad) can't make WebP files, so pictures added there are saved as
  JPEGs instead. See **Picture storage** below to convert them later.
- **Recipe name** (required).
- **Category** (required): what kind of dish, like dessert, dip or breakfast.
- **Type** (required): what it is, like pie, cake or muffins.
- **Source** (optional): a cookbook's name, family recipe, a magazine.
- **More details** (optional): who it was handed down by, occasions (Thanksgiving, potluck…), the recipe
  typed out, and notes and tweaks.

### Blurring other recipes, cropping and rotating

Each picture in the form has a **Blur · crop · rotate** button. It opens the picture full screen with
three tools:

- **Keep**: draw a box around the recipe. Draw more boxes for extra columns or text that continues
  elsewhere on the page. Everything outside the boxes is blurred.
- **Hide**: draw boxes over anything to blur, like another recipe or a note. These work on their own or
  inside a Keep box.
- **Crop**: drag a box to trim the picture to.

The arrows rotate the picture. Tap a box to move it, resize it by its corners, or delete it. **Undo**
steps back, and **Start over** clears everything. Edited pictures are marked **Edited** in the form.

The unedited picture is kept too (in `images/originals/`), so you can reopen the editor any time to
change the boxes, or press **Start over** to undo all the edits.

Tap a suggestion to use it, or type a new one and press Enter. A recipe can have more than one category
or type. Typing an existing name in different capitals ("dessert" vs "Dessert") uses the existing one.

**Scanners:** save scans as JPEG or PNG pictures. PDFs can't be added.

## Browsing

- The homepage groups recipes by **Category**, **Type**, **Source**, or shows them all **A–Z**. Change the
  default in **Settings** (gear icon) → **Group recipes by**.
- **Show** narrows the list to one category, type, source or occasion, or just **Favorites**. Search looks
  through names, tags, typed recipes and notes.
- Tap a recipe to open it, then tap a picture to see it full screen. Swipe or use the arrows to flip pages,
  and **Zoom** to read small handwriting.
- **Print** prints the recipe's details and typed text, then each picture on its own page.
- **Share link** copies a link to that one recipe (on a phone it opens the share menu).
- **Add to favorites** stars a recipe.

## Tidying tags

The **Tags** page lists every category, type, source and occasion with how many recipes use it.
**Rename** changes it on every recipe. Renaming one to match another, like "Desserts" to "Dessert",
merges them.

## Picture storage

**Settings → Picture storage** shows how much space the pictures take up now, and how big the whole
repository is with all its old versions.

- **Convert … picture files to WebP** re-saves every JPEG the recipes use (large copies, thumbnails and
  the editor's unedited originals) as WebP, deletes the JPEGs and updates the recipes. It saves 20
  pictures per commit, so if it stops partway, press it again and it carries on. It only works in
  Chrome, Edge or Firefox on a computer, because Safari can't make WebP files.
- **Erase old versions…** is what actually shrinks the repository. GitHub keeps every old version of
  every file, so converted or deleted pictures still count until they're erased. This keeps every file
  exactly as it is now and erases everything older, so you can't roll back to earlier versions
  afterward. GitHub can take a while, sometimes a few days, to show the smaller size.

Every so often, after recipes have been added from Safari, run the converter from a computer, then
**Erase old versions**.

## How it works (if you're curious)

Every add, edit, favorite and delete is a single commit to the repository made through the GitHub API, so
the repository's history is a full record of every change and anything can be rolled back there, back
to the last time **Erase old versions** was used.
