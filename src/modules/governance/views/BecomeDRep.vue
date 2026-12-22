<template>
  <div class="become-drep">
    <!-- Header ------------------------------------------------------------ -->
    <header class="become-drep__header">
      <div class="d-flex align-center ga-2">
        <h1 class="t-display">{{ vaultMode ? $t('gerovault.gov.become.title', { vault: vaultName }) : $t(pageTitleKey) }}</h1>
        <InfoTooltip
          v-if="!vaultMode && (!ownRegistered || ownUpdate)"
          open-on-tap
          :label="$t(pageTitleKey)"
          :text="$t(ownUpdate ? 'governance.drepUpdateIntro' : 'governance.becomeDRepIntro')"
        />
      </div>
      <p v-if="vaultMode" class="t-body become-drep__intro">
        {{ $t(vaultUpdate ? 'gerovault.gov.become.updateIntro' : 'gerovault.gov.become.intro', { threshold: vaultThreshold, owners: vaultOwners }) }}
      </p>
    </header>

    <!-- No DRep key: watch-only wallets never derive one, so there is nothing
         to register and nothing to sign with. -->
    <!-- Vault mode (GV-93): the vault and its DRep script load first. -->
    <div v-if="vaultMode && !vaultContext" class="become-drep__checking" data-test="become-drep-vault-loading">
      <v-skeleton-loader type="article" />
    </div>
    <ErrorState v-else-if="!drepCredentialHex" :message="vaultMode ? $t('gerovault.gov.become.noDRep') : $t('governance.watchWalletReadOnly')" />

    <div v-else-if="checkingRegistration" class="become-drep__checking">
      <v-skeleton-loader type="article" />
    </div>

    <!-- Submitted, waiting on the indexer ---------------------------------- -->
    <section v-else-if="showSyncing" class="glass-panel become-drep__panel become-drep__syncing">
      <v-progress-circular indeterminate size="24" width="2" color="primary" />
      <div class="become-drep__syncing-copy">
        <h2 class="t-heading">{{ $t('governance.drepRegistrationSyncing') }}</h2>
        <p class="t-body-sm">{{ $t('governance.drepRegistrationSyncingHint') }}</p>
        <p class="t-caption g-mono become-drep__id">{{ drepIdDisplay }}</p>
      </div>
    </section>

    <ErrorState
      v-else-if="registrationLookupFailed"
      :message="$t('governance.drepLookupFailed')"
      retryable
      @retry="loadRegistration()"
    />

    <!-- Already registered: a new profile, or the retire path --------------- -->
    <section v-else-if="alreadyRegistered && !updateMode" class="become-drep__registered">
      <div class="glass-panel become-drep__panel">
        <div class="d-flex align-center ga-2">
          <h2 class="t-heading">{{ $t('governance.drepRegisteredTitle') }}</h2>
          <InfoTooltip open-on-tap :label="$t('governance.drepRegisteredTitle')" :text="$t('governance.drepRegisteredHint')" />
        </div>

        <div class="become-drep__facts">
          <div class="become-drep__fact">
            <span class="t-label">{{ $t('governance.myDRepId') }}</span>
            <span class="t-body-sm g-mono become-drep__id">
              {{ truncate(drepIdDisplay) }}<CopyButton small :value="drepIdDisplay" />
            </span>
          </div>
          <div class="become-drep__fact">
            <span class="t-label">{{ $t('governance.drepDepositTitle') }}</span>
            <span class="t-body-lg g-num">{{ depositDisplay }}</span>
            <span class="t-caption">{{ $t('governance.drepDepositRefundCaption') }}</span>
          </div>
        </div>

        <p class="t-body-sm">{{ $t('governance.drepRetireCaption') }}</p>

        <!-- An update leaves this DRep registered, so its waiting state is a line
             here and not the "syncing" panel a registration gets. -->
        <p v-if="updateInFlight" class="t-body-sm become-drep__ok" role="status" data-test="become-drep-update-pending">
          <v-icon size="14" color="success">mdi-check-circle-outline</v-icon>
          {{ $t('governance.drepUpdatePending') }}
        </p>
        <!-- In a block, by this wallet's own history, while the directory still shows what was
             there before. Said here so that no other tool's older answer reads as a failure. -->
        <p v-else-if="directoryBehind" class="t-body-sm become-drep__ok" role="status" data-test="become-drep-directory-lag">
          <v-icon size="14" color="success">mdi-check-circle-outline</v-icon>
          {{ $t('governance.drepDirectoryLag') }}
        </p>

        <div class="become-drep__footer">
          <GButton
            v-if="!retireTx && !vaultMode"
            tier="secondary"
            :disabled="!!updateRefusal || updatePending"
            data-test="become-drep-update"
            @click="startUpdate()"
          >
            {{ $t('governance.drepUpdateProfile') }}
          </GButton>
          <InfoTooltip v-if="!retireTx && !vaultMode" open-on-tap :label="$t('governance.drepUpdateProfile')" :text="$t('governance.drepUpdateCaption')" />
          <!-- A disabled button says why. -->
          <span v-if="!retireTx && !vaultMode && updateRefusal" class="t-caption become-drep__refused" role="status" data-test="become-drep-update-refused">
            <v-icon size="14" color="var(--g-text-3)">mdi-information-outline</v-icon>
            {{ updateRefusal }}
          </span>
          <span v-if="!retireTx && !vaultMode" class="become-drep__footer-gap"></span>
          <GButton
            v-if="!retireTx"
            tier="destructive"
            :loading="building"
            data-test="become-drep-retire"
            @click="startRetire()"
          >
            {{ $t('governance.drepRetire') }}
          </GButton>
        </div>

        <!-- The vault retires by a proposal its owners sign: this owner signs it here. -->
        <VaultGovSignStep v-if="retireTx && vaultMode && vaultGov && vaultContext" :gov="vaultGov" :context="vaultContext" />
        <TransactionAuthSection
          v-if="retireTx && !vaultMode"
          :wallet-type="loggedWallet && loggedWallet.type"
          :is-prf-wallet="isPrfWallet"
          :is-signed="isSubmit"
          :loading="loading"
          :password="spendingPassword"
          :password-label="$t('wallet.spendingPassword')"
          :password-rules="passwordRules"
          :submit-text="$t('governance.drepRetire')"
          :submit-elevation="0"
          :show-bt-toggle="!!(loggedWallet && loggedWallet.btSupported) && !isSubmit"
          :is-b-t="isBT"
          :usb-text="$t('governance.usb')"
          :bluetooth-text="$t('governance.bluetooth')"
          @update:password="spendingPassword = $event"
          @update:isBT="isBT = $event"
          @passkey-success="handlePassKeyAuthSuccess"
          @passkey-error="handlePassKeyAuthError"
          @autofill-success="handlePassKeySuccess"
          @autofill-error="handlePassKeyError"
          @submit="sign()"
          @password-field-ref="setPasswordFieldRef"
        />
      </div>
    </section>

    <!-- The three-step registration flow ----------------------------------- -->
    <template v-else>
      <ol class="become-drep__steps">
        <li v-for="step in steps" :key="step.index" class="become-drep__step">
          <button
            type="button"
            class="become-drep__step-btn"
            :class="{ 'become-drep__step-btn--active': step.index === currentStep }"
            :disabled="step.index > furthestStep"
            @click="goToStep(step.index)"
          >
            <span
              class="become-drep__step-dot"
              :class="{
                'become-drep__step-dot--done': step.index < currentStep,
                'become-drep__step-dot--active': step.index === currentStep,
              }"
            >
              <v-icon v-if="step.index < currentStep" size="12">mdi-check</v-icon>
              <template v-else>{{ step.index }}</template>
            </span>
            <span class="t-body-sm become-drep__step-label">{{ step.label }}</span>
          </button>
        </li>
      </ol>

      <div class="become-drep__body">
        <div class="become-drep__main">
          <CustomStepper :steps="steps" :current-step="currentStep">
            <!-- Step 1: profile ------------------------------------------- -->
            <v-stepper-window-item :value="1" class="become-drep__content">
              <div class="glass-panel become-drep__panel">
                <div class="become-drep__panel-head">
                  <h2 class="t-heading">{{ $t('governance.drepProfileStep') }}</h2>
                  <p class="t-body-sm">{{ $t('governance.drepProfileStepHint') }}</p>
                </div>

                <!-- Update: where the form starts from, and what publishing does to
                     the current profile. The copy the form is filled from is the
                     directory's, never the author's own link (the wallet does not
                     open it), so it is offered for review, not vouched for. -->
                <div v-if="ownUpdate" class="become-drep__handle" role="status" data-test="become-drep-update-source">
                  <v-icon size="16" color="var(--g-text-3)">mdi-information-outline</v-icon>
                  <span class="become-drep__handle-text">
                    <span class="t-body-sm">{{ $t(startedFromCurrent ? 'governance.drepUpdateFromCurrent' : startedBehind ? 'governance.drepUpdateDirectoryBehind' : 'governance.drepUpdateStartsEmpty') }}</span>
                    <span v-if="notCarried.length" class="t-caption" data-test="become-drep-update-not-carried">
                      {{ $t('governance.drepUpdateNotCarried', { fields: notCarried.join(', ') }) }}
                    </span>
                  </span>
                </div>

                <v-text-field
                  v-model="profile.givenName"
                  variant="outlined"
                  density="compact"
                  :label="$t('governance.drepGivenName')"
                  :counter="MAX_GIVEN_NAME_LENGTH"
                  :error-messages="errorFor('givenName')"
                  data-test="become-drep-name"
                  @blur="touch('givenName')"
                >
                  <template #append>
                    <InfoTooltip open-on-tap :label="$t('governance.drepGivenName')" :text="$t('governance.drepGivenNameHint')" />
                  </template>
                </v-text-field>

                <v-textarea
                  v-model="profile.objectives"
                  variant="outlined"
                  density="compact"
                  rows="3"
                  auto-grow
                  :label="$t('governance.drepObjectives')"
                  :counter="MAX_PROSE_LENGTH"
                  :error-messages="errorFor('objectives')"
                  data-test="become-drep-objectives"
                  @blur="touch('objectives')"
                >
                  <template #append>
                    <InfoTooltip open-on-tap :label="$t('governance.drepObjectives')" :text="$t('governance.drepObjectivesHint')" />
                  </template>
                </v-textarea>

                <v-textarea
                  v-model="profile.motivations"
                  variant="outlined"
                  density="compact"
                  rows="3"
                  auto-grow
                  :label="$t('governance.drepMotivations')"
                  :counter="MAX_PROSE_LENGTH"
                  :error-messages="errorFor('motivations')"
                  data-test="become-drep-motivations"
                  @blur="touch('motivations')"
                >
                  <template #append>
                    <InfoTooltip open-on-tap :label="$t('governance.drepMotivations')" :text="$t('governance.drepMotivationsHint')" />
                  </template>
                </v-textarea>

                <v-textarea
                  v-model="profile.qualifications"
                  variant="outlined"
                  density="compact"
                  rows="3"
                  auto-grow
                  :label="$t('governance.drepQualifications')"
                  :counter="MAX_PROSE_LENGTH"
                  :error-messages="errorFor('qualifications')"
                  data-test="become-drep-qualifications"
                  @blur="touch('qualifications')"
                >
                  <template #append>
                    <InfoTooltip open-on-tap :label="$t('governance.drepQualifications')" :text="$t('governance.drepQualificationsHint')" />
                  </template>
                </v-textarea>

                <v-text-field
                  v-model="paymentInput"
                  variant="outlined"
                  density="compact"
                  :label="$t('governance.drepPaymentAddressOptional')"
                  :hint="$t('governance.drepOwnPaymentAddressHint')"
                  :error-messages="paymentErrors"
                  :loading="handleState === 'resolving'"
                  persistent-hint
                  @blur="touch('paymentAddress')"
                />

                <!-- The common case, in one click: most DReps want support sent
                     to the wallet they are registering from, and typing it out
                     means copying a 103-character string between two screens. -->
                <div v-if="ownAddress" class="become-drep__own">
                  <GButton tier="tertiary" compact :disabled="usingOwnAddress" @click="useOwnAddress()">
                    <v-icon start size="16">mdi-wallet-outline</v-icon>
                    <!-- The label carries the disabled reason, so the button is
                         never inert without saying why. -->
                    {{ vaultMode
                      ? (usingOwnAddress ? $t('gerovault.gov.become.usingVault') : $t('gerovault.gov.become.useVault'))
                      : (usingOwnAddress ? $t('governance.drepUsingThisWallet') : $t('governance.drepUseThisWallet')) }}
                  </GButton>
                </div>

                <!-- An address the owner did not type and this wallet did not derive
                     is about to be published as "send support here". -->
                <p v-if="carriedAddressIsForeign" class="t-caption become-drep__host-note" role="status" data-test="become-drep-update-address-note">
                  {{ $t('governance.drepUpdateAddressNotOwn') }}
                </p>

                <!-- A handle is a POINTER, and what CIP-119 publishes is an
                     address. So the address it resolves to is shown here: it is
                     what goes in the document, it is what delegators will send
                     to, and it will not follow the handle if it is ever sold. -->
                <div v-if="handleState === 'resolved' && resolvedHandle" class="become-drep__handle">
                  <v-icon size="16" color="var(--g-success)">mdi-check-circle-outline</v-icon>
                  <span class="become-drep__handle-text">
                    <span class="t-body-sm">{{ $t('governance.drepHandleResolved', { handle: resolvedHandle.handle }) }}</span>
                    <span class="t-caption g-mono become-drep__handle-address">{{ resolvedHandle.address }}</span>
                    <span class="t-caption">{{ $t('governance.drepHandlePublishesAddress') }}</span>
                  </span>
                </div>

                <!-- Profile picture (CIP-119 `image`).
                     A link plus the fingerprint of the file behind it: the
                     standard requires both, so that a reader can tell the hosted
                     picture was not swapped. The wallet never opens the link
                     (see `verifyUploadedBytes`), so the fingerprint comes from
                     the same file, chosen here. -->
                <section class="become-drep__group" data-test="become-drep-picture">
                  <div class="d-flex align-center ga-2">
                    <h3 class="t-body-lg">{{ $t('governance.drepPictureTitle') }}</h3>
                    <InfoTooltip open-on-tap :label="$t('governance.drepPictureTitle')" :text="$t('governance.drepPictureHint')" />
                  </div>
                  <v-text-field
                    v-model="imageUrl"
                    variant="outlined"
                    density="compact"
                    :label="$t('governance.drepImageUrl')"
                    :hint="$t('governance.drepImageUrlHint')"
                    :error-messages="imageUrlErrors"
                    persistent-hint
                    data-test="become-drep-image-url"
                    @blur="touch('image')"
                  />
                  <div class="become-drep__hosting-row">
                    <GButton tier="secondary" compact data-test="become-drep-image-pick" @click="pickImage()">
                      <v-icon start size="16">mdi-image-outline</v-icon>
                      {{ imageFile ? $t('governance.drepImageChangeFile') : $t('governance.drepImageChooseFile') }}
                    </GButton>
                    <InfoTooltip open-on-tap :label="$t('governance.drepImageChooseFile')" :text="$t('governance.drepImageFileHint')" />
                    <!-- One status in one place, so the row never changes shape:
                         the chosen file, what is still missing, or nothing yet. -->
                    <span v-if="imageFile && imageFile.published" class="t-caption become-drep__picture-file" data-test="become-drep-image-carried">
                      {{ $t('governance.drepImageFromCurrent', { hash: shortImageHash }) }}
                    </span>
                    <span v-else-if="imageFile" class="t-caption become-drep__picture-file" data-test="become-drep-image-file">
                      {{ $t('governance.drepImageFileChosen', { name: imageFile.name, hash: shortImageHash }) }}
                    </span>
                    <span v-else-if="imageFileMissing" class="t-body-sm become-drep__bad" role="alert" data-test="become-drep-image-missing">
                      <v-icon size="14" color="error">mdi-alert-circle-outline</v-icon>
                      {{ $t('governance.drepImageFileMissing') }}
                    </span>
                    <span v-else class="t-caption">{{ $t('governance.drepImageNoFile') }}</span>
                    <GButton
                      v-if="imageFile || imageUrl"
                      tier="tertiary"
                      compact
                      data-test="become-drep-image-remove"
                      @click="removeImage()"
                    >
                      {{ $t('governance.drepImageRemove') }}
                    </GButton>
                  </div>
                  <input
                    ref="imageInput"
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                    class="become-drep__file-input"
                    data-test="become-drep-image-input"
                    @change="onImageChosen"
                  />
                </section>

                <!-- Links (CIP-119 `references`): where else this DRep can be
                     found, and optionally one that proves who they are. -->
                <section class="become-drep__group" data-test="become-drep-links">
                  <div class="d-flex align-center ga-2">
                    <h3 class="t-body-lg">{{ $t('governance.drepLinksTitle') }}</h3>
                    <InfoTooltip open-on-tap :label="$t('governance.drepLinksTitle')" :text="$t('governance.drepLinksHint')" />
                  </div>
                  <div
                    v-for="(link, index) in links"
                    :key="link.id"
                    class="become-drep__link"
                    data-test="become-drep-link-row"
                  >
                    <v-select
                      v-model="link.type"
                      attach
                      variant="outlined"
                      density="compact"
                      hide-details="auto"
                      :items="linkTypes"
                      item-title="title"
                      item-value="value"
                      :label="$t('common.type')"
                    />
                    <v-text-field
                      v-model="link.label"
                      variant="outlined"
                      density="compact"
                      hide-details="auto"
                      :label="$t('governance.drepLinkLabel')"
                      :error-messages="linkErrors(link).label"
                      data-test="become-drep-link-label"
                      @blur="touch(linkField(link))"
                    />
                    <v-text-field
                      v-model="link.uri"
                      variant="outlined"
                      density="compact"
                      hide-details="auto"
                      :label="$t('governance.drepLinkUrl')"
                      :error-messages="linkErrors(link).uri"
                      data-test="become-drep-link-uri"
                      @blur="touch(linkField(link))"
                    />
                    <v-btn
                      icon
                      variant="text"
                      size="small"
                      :aria-label="$t('governance.drepRemoveLink')"
                      data-test="become-drep-link-remove"
                      @click="removeLink(index)"
                    >
                      <v-icon size="18">mdi-close</v-icon>
                    </v-btn>
                  </div>
                  <div class="become-drep__hosting-row">
                    <GButton
                      tier="tertiary"
                      compact
                      :disabled="linksFull"
                      data-test="become-drep-link-add"
                      @click="addLink()"
                    >
                      <v-icon start size="16">mdi-plus</v-icon>
                      {{ $t('governance.drepAddLink') }}
                    </GButton>
                    <!-- A disabled button says why. -->
                    <span v-if="linksFull" class="t-caption">{{ $t('governance.drepLinksMax', { max: MAX_REFERENCES }) }}</span>
                  </div>
                  <!-- What makes a proof of identity a proof: the page it points
                       to has to show this DRep ID. Shown with the ID to copy,
                       because that is the next thing the reader has to do. -->
                  <div v-if="hasIdentityLink" class="become-drep__handle" data-test="become-drep-identity-note">
                    <v-icon size="16" color="var(--g-text-3)">mdi-shield-account-outline</v-icon>
                    <span class="become-drep__handle-text">
                      <span class="t-body-sm">{{ $t('governance.drepIdentityHint') }}</span>
                      <span class="t-caption g-mono become-drep__handle-address">
                        {{ drepIdDisplay }}<CopyButton x-small :value="drepIdDisplay" />
                      </span>
                    </span>
                  </div>
                </section>
              </div>
            </v-stepper-window-item>

            <!-- Step 2: deposit, keys, hosting ---------------------------- -->
            <v-stepper-window-item :value="2" class="become-drep__content">
              <div class="glass-panel become-drep__panel">
                <h2 class="t-heading">{{ $t(updateMode ? 'governance.drepUpdateStepHost' : 'governance.drepStepDepositKeys') }}</h2>

                <div class="become-drep__facts">
                  <!-- An update moves no deposit, so no amount is shown for it. -->
                  <div v-if="updateMode" class="become-drep__fact" data-test="become-drep-update-deposit">
                    <span class="t-label">{{ $t('governance.drepDepositTitle') }}</span>
                    <span class="t-body-lg">{{ $t('governance.drepUpdateNoDeposit') }}</span>
                    <span class="t-caption">{{ $t('governance.drepUpdateDepositCaption') }}</span>
                  </div>
                  <div v-else class="become-drep__fact">
                    <span class="t-label">{{ $t('governance.drepDepositTitle') }}</span>
                    <span class="t-body-lg g-num">{{ depositDisplay }}</span>
                    <span class="t-caption">{{ $t('governance.drepDepositCaption') }}</span>
                  </div>
                  <div class="become-drep__fact">
                    <div class="d-flex align-center ga-2">
                      <span class="t-label">{{ $t('governance.myDRepId') }}</span>
                      <InfoTooltip open-on-tap :label="$t('governance.myDRepId')" :text="$t('governance.drepIdCaption')" />
                    </div>
                    <span class="t-body-sm g-mono become-drep__id">
                      {{ truncate(drepIdDisplay) }}<CopyButton small :value="drepIdDisplay" />
                    </span>
                  </div>
                </div>

                <!-- Hosting.
                     Presented as an ordered list because it IS one, and because
                     ONE OF THE STEPS HAPPENS OUTSIDE THIS APP. Laid out flat,
                     the four controls read as unrelated widgets, and the largest
                     thing on screen was the metadata hash — the one item with
                     nothing to do attached to it. The hash is now a footnote to
                     step 1, which is what it is: the fingerprint of the bytes
                     that button hands over. -->
                <div class="become-drep__hosting">
                  <div class="d-flex align-center ga-2">
                    <h3 class="t-body-lg">{{ $t('governance.drepHostingStep') }}</h3>
                    <InfoTooltip open-on-tap :label="$t('governance.drepHostingStep')" :text="$t('governance.drepHostingStepHint')" />
                  </div>

                  <ol class="become-drep__host-steps">
                    <!-- 1. Get the bytes -->
                    <li class="become-drep__host-step">
                      <span class="become-drep__host-num" aria-hidden="true">1</span>
                      <div class="become-drep__host-body">
                        <span class="t-body-sm become-drep__host-title">{{ $t('governance.drepHostStepDownload') }}</span>
                        <div class="become-drep__hosting-row">
                          <GButton tier="secondary" compact @click="downloadDocument()">
                            <v-icon start size="16">mdi-download</v-icon>
                            {{ $t('governance.drepDownloadFile') }}
                          </GButton>
                          <CopyButton small :value="anchor.text" />
                        </div>
                        <!-- Demoted to a detail: it is a cross-check value, not
                             a task. Open it to compare against gov.tools later. -->
                        <details class="become-drep__fingerprint">
                          <summary class="t-caption become-drep__fingerprint-summary">
                            {{ $t('governance.drepFingerprintLabel') }}
                            <span class="g-mono">{{ shortHash }}</span>
                          </summary>
                          <span class="t-caption g-mono become-drep__hash-value">
                            {{ anchor.hash }}<CopyButton x-small :value="anchor.hash" />
                          </span>
                        <span class="t-caption">{{ $t('governance.drepHostStepDownloadCopy') }}</span>
                        </details>
                      </div>
                    </li>

                    <!-- 2. The step that is not in this app -->
                    <li class="become-drep__host-step">
                      <span class="become-drep__host-num" aria-hidden="true">2</span>
                      <div class="become-drep__host-body">
                        <span class="t-body-sm become-drep__host-title">
                          {{ $t('governance.drepHostStepHost') }}
                          <span class="t-caption become-drep__host-away">{{ $t('governance.drepHostStepAway') }}</span>
                        </span>
                        <p class="t-caption become-drep__host-note">{{ $t('governance.drepHostStepHostHint') }}</p>
                      </div>
                    </li>

                    <!-- 3. The link that goes on chain -->
                    <li class="become-drep__host-step">
                      <span class="become-drep__host-num" aria-hidden="true">3</span>
                      <div class="become-drep__host-body">
                        <span class="t-body-sm become-drep__host-title">{{ $t('governance.drepHostStepLink') }}</span>
                        <v-text-field
                          v-model="anchorUrl"
                          variant="outlined"
                          density="compact"
                          :label="$t('governance.drepAnchorUrl')"
                          :hint="$t('governance.drepAnchorUrlHint')"
                          :error-messages="anchorUrlError"
                          persistent-hint
                          data-test="become-drep-anchor-url"
                          @blur="touch('anchorUrl')"
                        />
                      </div>
                    </li>

                    <!-- 4. Prove the hosted bytes still match -->
                    <li class="become-drep__host-step">
                      <span class="become-drep__host-num" aria-hidden="true">4</span>
                      <div class="become-drep__host-body become-drep__verify">
                      <div class="become-drep__verify-head">
                        <span class="t-body-sm become-drep__host-title">{{ $t('governance.drepVerifyFile') }}</span>
                        <InfoTooltip open-on-tap :label="$t('governance.drepVerifyFile')" :text="$t('governance.drepVerifyNoFetch')" />
                      </div>
                        <p class="t-body-sm">{{ $t('governance.drepVerifyHint') }}</p>
                        <p class="t-caption become-drep__host-note">{{ $t('governance.drepVerifyStakes') }}</p>
                        <div class="become-drep__hosting-row">
                          <GButton tier="secondary" compact @click="pickFile()">
                            <v-icon start size="16">mdi-file-upload-outline</v-icon>
                            {{ $t('governance.drepVerifyUpload') }}
                          </GButton>
                          <span v-if="anchorVerified" class="t-body-sm become-drep__ok">
                            <v-icon size="14" color="success">mdi-shield-check-outline</v-icon>
                            {{ $t('governance.drepVerifyMatch') }}
                          </span>
                          <span v-else-if="verification" class="t-body-sm become-drep__bad">
                            <v-icon size="14" color="error">mdi-alert-circle-outline</v-icon>
                            {{ $t('governance.drepVerifyMismatch', { hash: verification.hash }) }}
                          </span>
                          <span v-else class="t-caption">{{ $t('governance.drepVerifyPending') }}</span>
                        </div>
                        <input
                          ref="fileInput"
                          type="file"
                          accept=".json,.jsonld,application/json"
                          class="become-drep__file-input"
                          data-test="become-drep-verify-input"
                          @change="onFileChosen"
                        />
                      </div>
                    </li>
                  </ol>
                </div>

                <!-- Acknowledgements -->
                <div class="become-drep__acks" data-test="become-drep-acks">
                  <span class="t-label">{{ $t('governance.drepBeforeYouSign') }}</span>
                  <v-checkbox v-model="ackPublic" density="compact" hide-details>
                    <template #label>
                      <span class="t-body-sm">{{ $t('governance.drepAcknowledgePublic') }}</span>
                    </template>
                  </v-checkbox>
                  <v-checkbox v-model="ackInactivity" density="compact" hide-details>
                    <template #label>
                      <span class="t-body-sm">{{ $t('governance.drepAcknowledgeInactivity') }}</span>
                    </template>
                  </v-checkbox>
                  <v-checkbox v-model="ackVotes" density="compact" hide-details>
                    <template #label>
                      <span class="t-body-sm">{{ $t('governance.drepAcknowledgeVotes') }}</span>
                    </template>
                  </v-checkbox>
                </div>
              </div>
            </v-stepper-window-item>

            <!-- Step 3: review and sign ----------------------------------- -->
            <v-stepper-window-item :value="3" class="become-drep__content">
              <div class="glass-panel become-drep__panel">
                <div class="become-drep__panel-head">
                  <div class="d-flex align-center ga-2">
                    <h2 class="t-heading">{{ $t('governance.drepReviewStep') }}</h2>
                    <InfoTooltip v-if="!vaultMode" open-on-tap :label="$t('governance.drepReviewStep')" :text="$t('governance.drepSigningHint')" />
                  </div>
                  <p class="t-body-sm">{{ $t(updateMode ? 'governance.drepUpdateReviewHint' : 'governance.drepReviewStepHint') }}</p>
                </div>

                <ErrorState
                  v-if="buildError"
                  :message="buildError"
                  retryable
                  @retry="buildRegistration()"
                />

                <div v-else-if="building" class="become-drep__content-loading">
                  <v-skeleton-loader type="list-item-three-line" />
                </div>

                <!-- `buildIsStale` covers "nothing built" as well as "built for
                     a different anchor", so a superseded transaction can never
                     render under the verified badge. -->
                <template v-else-if="!buildIsStale">
                  <dl class="become-drep__summary">
                    <!-- An update is named as one and shown to move no deposit: the
                         same screen registers, and a registration locks one. -->
                    <template v-if="updateMode">
                      <div class="become-drep__summary-row" data-test="become-drep-review-certificate">
                        <dt class="t-body-sm">{{ $t('governance.drepUpdateCertificate') }}</dt>
                        <dd class="become-drep__summary-pair">
                          <span class="t-body-sm">{{ $t('governance.drepUpdateCertificateName') }}</span>
                          <span class="t-caption g-mono">update_drep_cert</span>
                        </dd>
                      </div>
                      <div class="become-drep__summary-row" data-test="become-drep-review-deposit">
                        <dt class="t-body-sm">{{ $t('governance.drepDepositTitle') }}</dt>
                        <dd class="t-body-sm">{{ $t('governance.drepUpdateNoDepositTaken') }}</dd>
                      </div>
                    </template>
                    <template v-else>
                      <div class="become-drep__summary-row">
                        <dt class="t-body-sm">{{ $t('governance.registrationCertificate') }}</dt>
                        <dd class="t-caption g-mono">reg_drep_cert</dd>
                      </div>
                      <div class="become-drep__summary-row">
                        <dt class="t-body-sm">{{ $t('governance.drepDepositTitle') }}</dt>
                        <dd class="t-body-sm g-num">{{ depositDisplay }}</dd>
                      </div>
                    </template>
                    <div v-if="!vaultMode" class="become-drep__summary-row">
                      <dt class="t-body-sm">{{ $t('governance.txFee') }}</dt>
                      <dd class="t-body-sm g-num">{{ feeDisplay }}</dd>
                    </div>
                    <!-- Both halves of the anchor are shown, because both are
                         what the signature commits to permanently. -->
                    <div class="become-drep__summary-row" data-test="become-drep-review-url">
                      <dt class="t-body-sm">{{ $t('governance.drepAnchorUrl') }}</dt>
                      <dd class="t-caption g-mono become-drep__summary-url">{{ anchorUrl }}</dd>
                    </div>
                    <!-- The other half, in full: on an update it is the one value
                         that tells the new anchor from the one it replaces. -->
                    <div v-if="updateMode" class="become-drep__summary-row" data-test="become-drep-review-hash">
                      <dt class="t-body-sm">{{ $t('governance.drepFingerprintLabel') }}</dt>
                      <dd class="t-caption g-mono become-drep__summary-url">{{ anchor.hash }}</dd>
                    </div>
                    <div class="become-drep__summary-row become-drep__summary-row--last">
                      <dt class="t-body-sm">{{ $t('governance.metadataAnchor') }}</dt>
                      <dd class="t-body-sm become-drep__ok">
                        <v-icon size="14" color="success">mdi-shield-check-outline</v-icon>
                        {{ $t('governance.drepVerifyMatch') }}
                      </dd>
                    </div>
                  </dl>

                  <p v-if="vaultMode" class="t-caption">{{ $t('gerovault.gov.become.signHint', { threshold: vaultThreshold, owners: vaultOwners }) }}</p>

                  <VaultGovSignStep v-if="vaultMode && vaultGov && vaultContext" :gov="vaultGov" :context="vaultContext" />
                  <TransactionAuthSection
                    v-else
                    :wallet-type="loggedWallet && loggedWallet.type"
                    :is-prf-wallet="isPrfWallet"
                    :is-signed="isSubmit"
                    :loading="loading"
                    :password="spendingPassword"
                    :password-label="$t('wallet.spendingPassword')"
                    :password-rules="passwordRules"
                    :submit-text="$t(ownUpdate ? 'governance.drepUpdateSign' : 'governance.signAndRegister')"
                    :submit-elevation="0"
                    :show-bt-toggle="!!(loggedWallet && loggedWallet.btSupported) && !isSubmit"
                    :is-b-t="isBT"
                    :usb-text="$t('governance.usb')"
                    :bluetooth-text="$t('governance.bluetooth')"
                    @update:password="spendingPassword = $event"
                    @update:isBT="isBT = $event"
                    @passkey-success="handlePassKeyAuthSuccess"
                    @passkey-error="handlePassKeyAuthError"
                    @autofill-success="handlePassKeySuccess"
                    @autofill-error="handlePassKeyError"
                    @submit="sign()"
                    @password-field-ref="setPasswordFieldRef"
                  />
                </template>

                <EmptyState v-else :message="$t('governance.noTransactionToSign')" />
              </div>
            </v-stepper-window-item>
          </CustomStepper>

          <div class="become-drep__footer">
            <!-- At step 1 of an update, Back returns to the registered panel. -->
            <GButton v-if="currentStep > 1 || ownUpdate" tier="tertiary" compact data-test="become-drep-back" @click="goBack()">
              {{ $t('governance.back') }}
            </GButton>
            <span class="become-drep__footer-gap"></span>
            <!-- A disabled button has to say what it is waiting for. Without
                 this the step could be blocked by a field error the reader has
                 not scrolled to, or by one that is not shown at all yet, and the
                 only signal was a button that did nothing when clicked. -->
            <span v-if="!canContinue && blockingReasons.length" class="t-caption become-drep__blocked" role="status">
              <v-icon size="14" color="var(--g-text-3)">mdi-information-outline</v-icon>
              {{ blockingReasons.join(' · ') }}
            </span>
            <GButton
              v-if="currentStep < 3"
              tier="primary"
              :disabled="!canContinue"
              :loading="building"
              @click="goNext()"
            >
              {{ continueLabel }}
            </GButton>
          </div>
        </div>

        <!-- Right column: the live preview ------------------------------- -->
        <aside class="become-drep__side">
          <div class="glass-panel become-drep__panel become-drep__panel--tight">
            <div class="d-flex align-center ga-2">
              <span class="t-label">{{ $t('governance.drepDirectoryPreview') }}</span>
              <InfoTooltip open-on-tap :label="$t('governance.drepDirectoryPreview')" :text="$t('governance.drepPreviewCaption')" />
            </div>
            <div class="become-drep__preview">
              <div class="become-drep__preview-head">
                <span class="become-drep__avatar">
                  <!-- The file chosen on this device, never the link: the wallet does not open it. -->
                  <img v-if="imagePreview" :src="imagePreview" alt="" class="become-drep__avatar-img" data-test="become-drep-preview-picture" />
                  <v-icon v-else size="16">mdi-account-outline</v-icon>
                </span>
                <span class="become-drep__preview-name">
                  <span class="t-body">{{ previewName }}</span>
                  <span class="t-caption g-mono">{{ truncate(drepIdDisplay) }}</span>
                </span>
              </div>
              <p class="t-caption become-drep__preview-blurb">{{ previewBlurb }}</p>
              <ul v-if="previewLinks.length" class="become-drep__preview-links" data-test="become-drep-preview-links">
                <li v-for="link in previewLinks" :key="link.id" class="t-caption">
                  <v-icon size="12">{{ link.type === 'Identity' ? 'mdi-shield-account-outline' : 'mdi-link-variant' }}</v-icon>
                  {{ link.label }}
                </li>
              </ul>
              <div v-if="!updateMode" class="become-drep__preview-tags">
                <span class="t-caption become-drep__chip">{{ $t('governance.drepNewBadge') }}</span>
                <span class="t-caption">{{ $t('governance.drepNewBadgeHint') }}</span>
              </div>
            </div>
          </div>

          <div class="glass-panel become-drep__panel become-drep__panel--tight become-drep__note">
            <v-icon size="16" color="warning">mdi-alert-outline</v-icon>
            <p class="t-caption">
              {{ $t('governance.drepCommitmentNote') }}
              <a :href="GOV_TOOLS_DOCS" target="_blank" rel="noopener noreferrer">
                {{ $t('governance.drepCommitmentLink') }}
              </a>
            </p>
          </div>
        </aside>
      </div>
    </template>

    <KeystoneSignDialog
      :isOpen="!!overlay && !!loggedWallet && loggedWallet.type === WalletType.Keystone"
      :keystoneType="keystoneType"
      :keystoneCbor="keystoneCbor"
      @close="resetState()"
      @scan="onKeystoneScan"
      @error="onKeystoneError"
      @progress="onKeystoneProgress"
    />
    <!-- A vault DRep signature on a Ledger, Trezor or Keystone shows what the device should show (GV-62). -->
    <VaultDevicePrompts v-if="vaultMode" />
  </div>
</template>

<script setup lang="ts">
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
import { computed, onActivated, onDeactivated, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';

import { useTranslation } from '@/shared/composables/useTranslation';
import { useTransactionSigning } from '@/shared/composables/useTransactionSigning';
import { walletStore } from '@/stores/walletStore';
import { networkStore } from '@/stores/networkStore';
import {
  nexusTxApi,
  walletUtxosToNexusInputs,
  type BuildTxResponse,
  type NexusTxInput,
} from '@/api/nexus-tx-api';
import { toLovelace } from '@/shared/utils/lovelace';
import filters from '@/shared/utils/filters';
import { isCardanoTx } from '@/models/transaction.types';
import { Blockchain, Network, WalletType } from '@/models/types';
import snackbar from '@/plugins/snackbar';
import { debugLog } from '@/utils/debug';
import debounce from 'lodash/debounce';
import adaHandleApi from '@/api/ada-handle.api';
import { handleName, looksLikeHandle, readHandleResponse } from '@/modules/governance/utils/handleAddress';
import {
  buildCip119Anchor,
  isAnchorUrl,
  isReferenceUri,
  referenceIssue,
  sha256Hex,
  validateCip119Profile,
  verifyUploadedBytes,
  MAX_ANCHOR_URL_LENGTH,
  MAX_GIVEN_NAME_LENGTH,
  MAX_IMAGE_FILE_BYTES,
  MAX_PROSE_LENGTH,
  MAX_REFERENCES,
  type Cip119Profile,
  type Cip119Verification,
} from '@/shared/utils/cip119';
import {
  anchorIdentity,
  currentDRepProfile,
  drepCertificateKind,
  isRegisteredDRep,
  signedFeeLovelace,
  type CurrentDRepProfile,
} from '@/modules/governance/views/becomeDRep.state';
import { useOwnDRep } from '@/modules/governance/composables/useOwnDRep';
import { useBoundedRecheck } from '@/modules/governance/composables/useBoundedRecheck';
import { isConfirmedInHistory, RECHECK_DELAYS_MS, type OwnDRepAct } from '@/modules/governance/utils/ownDRep';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { useVaultSpend } from '@/modules/gerovault/spend/useVaultSpend';
import { useVaultGovProposal } from '@/modules/gerovault/governance/useVaultGovProposal';
import { drepDepositOf, vaultDRepStatusOf } from '@/modules/gerovault/governance/drepModel';
import { koiosDRepSource } from '@/modules/gerovault/governance/vaultDRepSource';
import VaultGovSignStep from '@/modules/gerovault/governance/VaultGovSignStep.vue';
import VaultDevicePrompts from '@/modules/gerovault/governance/VaultDevicePrompts.vue';

import CustomStepper from '@/shared/components/CustomStepper.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import CopyButton from '@/shared/components/CopyButton.vue';
import TransactionAuthSection from '@/shared/components/TransactionAuthSection.vue';
import KeystoneSignDialog from '@/shared/dialogs/KeystoneSignDialog.vue';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';

const { t } = useTranslation();
const { truncate, toCurrency } = filters;

/** Ours, not author-controlled, so it is a plain rel-guarded link. */
const GOV_TOOLS_DOCS = 'https://docs.gov.tools';

// ---------------------------------------------------------------------------
// Wallet identity
// ---------------------------------------------------------------------------

const loggedWallet = computed(() => walletStore.loggedWallet);

// ---------------------------------------------------------------------------
// Vault mode (`?vault=<vaultId>`, GV-93; `&update=1` for a new profile)
// ---------------------------------------------------------------------------

/**
 * The same profile, hosting and verification steps, with a GeroVault vault as the DRep: the
 * credential is the vault's DRep script (every owner's DRep key, `vaultSpendContext`), and the last
 * step builds the certificate as a vault proposal that this owner signs here and the others sign on
 * their devices (`useVaultGovProposal`). Nothing is built by Nexus or signed with this wallet's own
 * DRep key. Only with the GeroVault flag on, and only for a vault this wallet holds.
 */
const route = useRoute();
const router = useRouter();
const vaultQuery = route.query['vault'];
const vaultMode = typeof vaultQuery === 'string' && /^[0-9a-f]{64}$/.test(vaultQuery) && featureFlagsStore.isVaultsEnabled();
const vaultUpdate = vaultMode && route.query['update'] === '1';
const vaultSpend = vaultMode ? useVaultSpend(ref(vaultQuery as string)) : null;
const vaultGov = vaultSpend ? useVaultGovProposal(vaultSpend) : null;
const vaultContext = computed(() => (vaultSpend?.load.value.status === 'ready' ? vaultSpend.load.value.context : null));
const vaultName = computed(() => (vaultSpend?.load.value.status === 'ready' ? vaultSpend.load.value.record.name ?? '' : ''));
const vaultThreshold = computed(() => vaultContext.value?.threshold ?? 0);
const vaultOwners = computed(() => vaultContext.value?.owners.length ?? 0);
/** The deposit the vault's registration paid, from the chain's record: what retiring refunds. */
const vaultRefund = ref<bigint | null>(null);

// ---------------------------------------------------------------------------
// Update profile: a registered DRep of this wallet's own key publishes a new one
// ---------------------------------------------------------------------------

/**
 * The same three steps as a registration, ending in an `update_drep_cert` that Nexus builds
 * (`buildDRepUpdateTx`) and this wallet's DRep key signs: a new anchor for the same DRep ID, with
 * no deposit taken or returned. Entered from the registered panel only, so it exists only for a
 * DRep the chain's record shows as registered.
 */
const ownUpdate = ref(false);
/** Either update: the vault's (`?update=1`) or this wallet's own. What the steps say differs from a registration. */
const updateMode = computed(() => vaultUpdate || ownUpdate.value);
/**
 * The profile signed here last. It is this DRep's profile from the moment its transaction confirms,
 * hours before the directory shows it, so the next update in this session starts from it.
 */
const signedProfile = ref<CurrentDRepProfile | null>(null);
/** Whether the update form was filled in from a current profile, and what of it the form could not hold. */
const startedFromCurrent = ref(false);
/** It was not, because the directory still shows the profile from before this wallet's newest certificate. */
const startedBehind = ref(false);
const notCarried = ref<string[]>([]);
/** The payment address the form was filled in with, to tell it from one the owner typed. */
const carriedAddress = ref('');
/** The picture link the form was filled in with: the carried-over fingerprint belongs to that link only. */
const carriedImageUrl = ref('');
/** The transaction of an update submitted here, until the wallet's history holds it as confirmed. */
const updateSubmitted = ref('');

/**
 * Why this wallet cannot sign a profile update, or empty when it can. The Trezor firmware has no
 * DRep certificates, so it is refused here, before anything is built or the device is asked;
 * Ledger and Keystone sign the certificate with the DRep key like the registration's.
 */
const updateRefusal = computed(() =>
  loggedWallet.value?.type === WalletType.Trezor ? (t('governance.drepUpdateTrezor') as string) : ''
);

/**
 * The wallet's own DRep credential. `drep129[0].cred` is the 28-byte key hash
 * as 56 hex chars, which is exactly what the Nexus builder wants. Watch wallets
 * derive no DRep keys at all, so this is empty for them and the flow refuses.
 */
const drepCredentialHex = computed(() => (vaultMode ? vaultContext.value?.drep?.hash ?? '' : walletStore.keys?.drep129?.[0]?.cred ?? ''));
const drepIdDisplay = computed(() => (vaultMode ? vaultContext.value?.drep?.drepId ?? '' : walletStore.keys?.drep129?.[0]?.address ?? ''));

// ---------------------------------------------------------------------------
// Deposit
// ---------------------------------------------------------------------------

/**
 * Informational only. The certificate's deposit is set server-side from the
 * node's own protocol parameters when the transaction is built, so this figure
 * cannot make the transaction wrong; it exists so the user knows what is about
 * to be locked before they get there.
 */
const depositLovelace = computed(() => toLovelace(networkStore.epochParams?.dRepDeposit));
// A registered vault shows what retiring refunds: the deposit its registration paid (the chain's record).
const depositDisplay = computed(() =>
  toCurrency((vaultMode && alreadyRegistered.value && vaultRefund.value !== null ? vaultRefund.value : depositLovelace.value).toString())
);

// ---------------------------------------------------------------------------
// Step 1: the CIP-119 profile
// ---------------------------------------------------------------------------

const profile = reactive<Cip119Profile>({
  givenName: '',
  objectives: '',
  motivations: '',
  qualifications: '',
  paymentAddress: '',
  // Both optional. Left blank they are omitted from the document, never emitted empty.
  image: { contentUrl: '' },
  references: [],
});

const issues = computed(() => validateCip119Profile(profile));
const profileValid = computed(() => issues.value.length === 0);

/** The document, its bytes and its hash, rebuilt on every keystroke. */
const anchor = computed(() => buildCip119Anchor(profile));

/** Enough of the hash to recognise it, for the collapsed summary line. */
const shortHash = computed(() => {
  const hash = anchor.value.hash;
  return hash.length > 14 ? `${hash.slice(0, 6)}…${hash.slice(-4)}` : hash;
});

const touched = reactive<Record<string, boolean>>({});
const showErrors = ref(false);

function touch(field: string): void {
  touched[field] = true;
}

// The codes of the fields `errorFor` serves: the name, the three texts and the
// payment address. The picture and the links have their own messages below
// (`imageUrlErrors`, `linkErrors`), because theirs depend on which half of the
// field is missing and, for a link, on which row.
const ISSUE_KEYS: Record<string, string> = {
  required: 'common.required',
  tooLong: 'governance.drepFieldTooLong',
  invalidAddress: 'governance.drepPaymentAddressInvalid',
};

function errorFor(field: keyof Cip119Profile): string[] {
  if (!showErrors.value && !touched[field]) return [];
  const issue = issues.value.find((candidate) => candidate.field === field);
  return issue ? [t(ISSUE_KEYS[issue.code] ?? 'errors.unknownError')] : [];
}

// ---------------------------------------------------------------------------
// Payment address: an address, or an ADA Handle that resolves to one
// ---------------------------------------------------------------------------

/**
 * What the reader typed. Separate from `profile.paymentAddress`, which holds
 * only what will actually be PUBLISHED — an address, never a handle.
 *
 * CIP-119's `paymentAddress` is an address field, and a handle is a transferable
 * pointer: publishing `$name` would send a delegator's support to whoever holds
 * that handle at the time, which may not be this DRep. So the handle is resolved
 * here and the resulting address is what goes into the document.
 */
const paymentInput = ref('');

/**
 * This wallet's own receive address — the same one the receive screen shows
 * (`keys.payment[0]`), so the two can never disagree about what "this wallet's
 * address" means.
 *
 * Empty until the keys are loaded, which hides the shortcut rather than offering
 * one that would fill in nothing.
 */
// In vault mode the vault's own address: support for the vault's DRep goes to the vault.
const ownAddress = computed(() => (vaultMode ? vaultContext.value?.baseAddress ?? '' : walletStore.keys?.payment?.[0]?.address ?? ''));

const usingOwnAddress = computed(() => !!ownAddress.value && paymentInput.value.trim() === ownAddress.value);

function useOwnAddress(): void {
  // Written to the INPUT, not to the profile, so it goes through the same watcher
  // as anything typed: one path decides what gets published.
  paymentInput.value = ownAddress.value;
  touch('paymentAddress');
}

type HandleState = 'idle' | 'resolving' | 'resolved' | 'notFound' | 'failed' | 'unsupported';

const handleState = ref<HandleState>('idle');
const resolvedHandle = ref<{ handle: string; address: string } | null>(null);
/** Guards against a slow lookup landing after a newer one. */
let handleTicket = 0;

/** Handles are a mainnet Cardano asset; there is nothing to resolve elsewhere. */
const handlesSupported = computed(
  () => loggedWallet.value?.chain === Blockchain.CARDANO && loggedWallet.value?.network === Network.MAINNET
);

const lookupHandle = debounce(async (raw: string): Promise<void> => {
  const ticket = ++handleTicket;
  try {
    const response = await adaHandleApi.resolve(handleName(raw));
    if (ticket !== handleTicket) return;
    // `readHandleResponse` owns the acceptance rule — nothing that is not a real
    // address becomes published metadata. See its header.
    const resolution = readHandleResponse(response);
    if (resolution.status === 'resolved') {
      resolvedHandle.value = { handle: raw, address: resolution.address };
      profile.paymentAddress = resolution.address;
      handleState.value = 'resolved';
      return;
    }
    resolvedHandle.value = null;
    profile.paymentAddress = '';
    handleState.value = 'notFound';
  } catch (err) {
    if (ticket !== handleTicket) return;
    debugLog('BecomeDRep: handle lookup failed', err);
    resolvedHandle.value = null;
    profile.paymentAddress = '';
    handleState.value = 'failed';
  }
}, 400);

watch(paymentInput, (next) => {
  const value = (next ?? '').trim();
  resolvedHandle.value = null;

  if (!value) {
    lookupHandle.cancel();
    handleTicket += 1;
    profile.paymentAddress = '';
    handleState.value = 'idle';
    return;
  }

  if (!looksLikeHandle(value)) {
    lookupHandle.cancel();
    handleTicket += 1;
    profile.paymentAddress = value;
    handleState.value = 'idle';
    return;
  }

  if (!handlesSupported.value) {
    lookupHandle.cancel();
    handleTicket += 1;
    profile.paymentAddress = '';
    handleState.value = 'unsupported';
    return;
  }

  // Nothing is published until the lookup succeeds. Leaving the previous
  // address in place would publish an address the field no longer shows.
  profile.paymentAddress = '';
  handleState.value = 'resolving';
  void lookupHandle(value);
});

const HANDLE_ERROR_KEYS: Partial<Record<HandleState, string>> = {
  notFound: 'governance.drepHandleNotFound',
  failed: 'governance.drepHandleLookupFailed',
  unsupported: 'governance.drepHandleMainnetOnly',
};

const paymentErrors = computed<string[]>(() => {
  // A failed handle is stated as soon as it fails, touched or not: the reader is
  // looking at the field they just typed into.
  const key = HANDLE_ERROR_KEYS[handleState.value];
  if (key) return [t(key) as string];
  if (handleState.value === 'resolving') return [];
  return errorFor('paymentAddress');
});

/** A handle still in flight, or one that never resolved, blocks the step. */
const paymentPending = computed(
  () => handleState.value === 'resolving' || !!HANDLE_ERROR_KEYS[handleState.value]
);

// ---------------------------------------------------------------------------
// Profile picture: a link, and the fingerprint of the file behind it
// ---------------------------------------------------------------------------

/**
 * CIP-119 publishes a linked picture as its URL plus the SHA-256 of the file, so
 * that anyone reading the profile can tell the hosted picture was not swapped.
 *
 * The wallet never opens an author-controlled link (the reason is on
 * `verifyUploadedBytes`), so it cannot hash the hosted picture itself. The owner
 * picks the same file here instead: it is read on this device, hashed, and never
 * sent anywhere. A pasted hash was considered and left out: nobody has a
 * picture's SHA-256 to hand, and a mistyped one publishes a profile whose
 * picture every tool reports as tampered with.
 */
const imageUrl = ref('');
/** `published`: the fingerprint is the current profile's (an update), not one of a file chosen here. */
const imageFile = ref<{ name: string; sha256: string; published?: boolean } | null>(null);
/** The chosen file as a data: URL, for the preview only. Never published. */
const imagePreview = ref('');
const imageInput = ref<HTMLInputElement | null>(null);

/** Past this the preview is skipped (a data: URL of it would sit in memory); the fingerprint is still taken. */
const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;
const PREVIEW_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml'];

// A fingerprint carried over from the current profile vouches for the picture at the link it came
// with. Behind another link there may be another picture, and a fingerprint that does not match it
// publishes a profile whose picture every tool reports as tampered with: the file is asked for again.
watch(imageUrl, (next) => {
  if (imageFile.value?.published && next.trim() !== carriedImageUrl.value) imageFile.value = null;
});

watch([imageUrl, imageFile], () => {
  const contentUrl = imageUrl.value.trim();
  const sha256 = imageFile.value?.sha256;
  profile.image = sha256 ? { contentUrl, sha256 } : { contentUrl };
});

const shortImageHash = computed(() => {
  const hash = imageFile.value?.sha256 ?? '';
  return hash.length > 14 ? `${hash.slice(0, 6)}…${hash.slice(-4)}` : hash;
});

const imageIssue = computed(() => issues.value.find((issue) => issue.field === 'image')?.code ?? null);
const imageNudged = computed(() => showErrors.value || !!touched['image']);

const imageUrlErrors = computed<string[]>(() => {
  // A link that cannot work is said at once; a link that is merely missing only
  // after the reader has been to the field or tried to continue.
  if (imageIssue.value === 'invalidUri') return [t('governance.drepLinkInvalid')];
  if (imageIssue.value === 'required' && imageNudged.value) return [t('governance.drepImageUrlMissing')];
  return [];
});

/** A usable link with no file chosen: the fingerprint is the missing half. */
const imageFileMissing = computed(() => imageIssue.value === 'missingHash' && imageNudged.value);

function pickImage(): void {
  imageInput.value?.click();
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    // The preview is a convenience: a file that cannot be drawn still gets its fingerprint.
    reader.onerror = () => resolve('');
    reader.readAsDataURL(file);
  });
}

/**
 * Counts what the owner last did with the picture (a file chosen, the picture removed). Reading
 * and hashing a file takes a moment, and a large file takes longer than a small one: without
 * this, a first file still being read when a second is chosen would finish last and put ITS
 * name and fingerprint beside the link, and the profile would publish a hash for the wrong file.
 */
let imageChoice = 0;

async function onImageChosen(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  // Clear immediately so re-picking the same file fires `change` again.
  input.value = '';
  if (!file) return;
  if (file.size > MAX_IMAGE_FILE_BYTES) {
    snackbar.setError(t('governance.drepImageTooLarge', { max: MAX_IMAGE_FILE_BYTES / (1024 * 1024) }));
    return;
  }
  const choice = ++imageChoice;
  try {
    const sha256 = await sha256Hex(new Uint8Array(await file.arrayBuffer()));
    const drawable = PREVIEW_TYPES.includes(file.type) && file.size <= MAX_PREVIEW_BYTES;
    const preview = drawable ? await readAsDataUrl(file) : '';
    // Something newer happened while this file was read: its result is not the owner's choice.
    if (choice !== imageChoice) return;
    imagePreview.value = preview;
    imageFile.value = { name: file.name, sha256 };
  } catch (error) {
    if (choice !== imageChoice) return;
    debugLog('BecomeDRep: could not read the picture file', error);
    snackbar.setError(t('governance.drepVerifyReadFailed'));
  }
}

function removeImage(): void {
  // A file still being read must not bring the picture back after it was removed.
  imageChoice += 1;
  imageUrl.value = '';
  imageFile.value = null;
  imagePreview.value = '';
  touched['image'] = false;
}

// ---------------------------------------------------------------------------
// Links: where else this DRep can be found, and a proof of who they are
// ---------------------------------------------------------------------------

interface LinkRow {
  /** Stable across removals, so a row keeps its own touched state and its own inputs. */
  id: number;
  /** `Other` is never offered for a new row: it is kept only on a row an update carried over. */
  type: 'Link' | 'Identity' | 'Other';
  label: string;
  uri: string;
}

let nextLinkId = 1;
const links = ref<LinkRow[]>([]);
const linksFull = computed(() => links.value.length >= MAX_REFERENCES);
const hasIdentityLink = computed(() => links.value.some((link) => link.type === 'Identity'));

const linkTypes = computed(() => [
  { title: t('governance.drepLinkTypeLink'), value: 'Link' },
  { title: t('governance.drepLinkTypeIdentity'), value: 'Identity' },
  // Listed only while a carried-over row holds it, so that row shows what it will publish.
  ...(links.value.some((link) => link.type === 'Other') ? [{ title: t('governance.drepLinkTypeOther'), value: 'Other' }] : []),
]);

watch(
  links,
  (rows) => {
    profile.references = rows.map(({ type, label, uri }) => ({ type, label, uri }));
  },
  { deep: true }
);

function addLink(): void {
  if (linksFull.value) return;
  links.value.push({ id: nextLinkId++, type: 'Link', label: '', uri: '' });
}

function removeLink(index: number): void {
  links.value.splice(index, 1);
}

function linkField(link: LinkRow): string {
  return `link-${link.id}`;
}

/**
 * What to say under one row. The rule is `referenceIssue`, the same one the
 * whole profile is validated with; this only decides WHERE the message goes and
 * when: an address that cannot work is said at once, a missing half only after
 * the reader has been to the row or tried to continue.
 */
function linkErrors(link: LinkRow): { label: string[]; uri: string[] } {
  const label = link.label.trim();
  const uri = link.uri.trim();
  const nudged = showErrors.value || !!touched[linkField(link)];
  const unfinished = referenceIssue(link) === 'required' && nudged;
  let uriErrors: string[] = [];
  if (uri && !isReferenceUri(uri)) uriErrors = [t('governance.drepLinkInvalid')];
  else if (unfinished && !uri) uriErrors = [t('governance.drepLinkUrlRequired')];
  return {
    label: unfinished && !label ? [t('governance.drepLinkLabelRequired')] : [],
    uri: uriErrors,
  };
}

const previewName = computed(() => profile.givenName.trim() || t('governance.drepPreviewNamePlaceholder'));
const previewBlurb = computed(
  () => profile.objectives.trim() || t('governance.drepPreviewBlurbPlaceholder')
);
/** Only the rows that will be published: a finished label and a usable address. */
const previewLinks = computed(() =>
  links.value
    .filter((link) => link.label.trim() !== '' && link.uri.trim() !== '' && referenceIssue(link) === null)
    .map((link) => ({ id: link.id, type: link.type, label: link.label.trim() }))
);

// ---------------------------------------------------------------------------
// Step 2: hosting, hash verification, acknowledgements
// ---------------------------------------------------------------------------

const anchorUrl = ref('');
const anchorUrlValid = computed(() => isAnchorUrl(anchorUrl.value));
const anchorUrlError = computed(() => {
  const url = anchorUrl.value.trim();
  // An EMPTY field is only a problem once the reader has been there, or has
  // tried to continue. A field with content in it that cannot work is a problem
  // NOW: pasting a link and reading "128 characters or fewer" as a hint, with no
  // indication that this link is 214 of them, is how the step got stuck.
  if (!url) return showErrors.value || touched['anchorUrl'] ? [t('common.required')] : [];
  if (url.length > MAX_ANCHOR_URL_LENGTH) {
    return [t('governance.drepAnchorUrlTooLong', { n: url.length, max: MAX_ANCHOR_URL_LENGTH })];
  }
  return anchorUrlValid.value ? [] : [t('governance.drepAnchorUrlInvalid')];
});

const verification = ref<Cip119Verification | null>(null);
/**
 * The hash that was actually verified. Kept separately so that editing the
 * profile after a successful upload invalidates the check instead of silently
 * carrying it forward onto a document the user never hosted.
 */
const verifiedAgainst = ref('');
const anchorVerified = computed(
  () => !!verification.value?.verified && verifiedAgainst.value === anchor.value.hash
);

const fileInput = ref<HTMLInputElement | null>(null);

function pickFile(): void {
  fileInput.value?.click();
}

async function onFileChosen(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  // Clear immediately so re-picking the same file fires `change` again.
  input.value = '';
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    verification.value = verifyUploadedBytes(anchor.value.hash, bytes);
    verifiedAgainst.value = anchor.value.hash;
  } catch (error) {
    debugLog('BecomeDRep: could not read the uploaded file', error);
    snackbar.setError(t('governance.drepVerifyReadFailed'));
  }
}

function downloadDocument(): void {
  // The bytes handed over here are the same ones that were hashed — that is the
  // whole point of routing both through buildCip119Anchor.
  const blob = new Blob([new Uint8Array(anchor.value.bytes)], { type: 'application/ld+json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'drep-metadata.jsonld';
  link.click();
  URL.revokeObjectURL(url);
}

const ackPublic = ref(false);
const ackInactivity = ref(false);
const ackVotes = ref(false);
const acknowledged = computed(() => ackPublic.value && ackInactivity.value && ackVotes.value);

// ---------------------------------------------------------------------------
// Stepper
// ---------------------------------------------------------------------------

const currentStep = ref(1);
const furthestStep = ref(1);

const steps = computed(() => [
  { index: 1, name: 'profile', label: t('governance.drepProfileStep') },
  { index: 2, name: 'deposit', label: t(updateMode.value ? 'governance.drepUpdateStepHost' : 'governance.drepStepDepositKeys') },
  { index: 3, name: 'review', label: t('governance.drepReviewStep') },
]);

const canContinue = computed(() => {
  if (currentStep.value === 1) return profileValid.value && !paymentPending.value;
  if (currentStep.value === 2) return anchorUrlValid.value && anchorVerified.value && acknowledged.value;
  return false;
});

/**
 * Why `canContinue` is false, in the reader's words.
 *
 * The step-2 gate is three separate conditions and the button showed none of
 * them: a link one character over Nexus's 128-character cap disabled the step
 * while the field itself stayed silent, because its error only rendered once the
 * field had been touched. Whatever blocks the step is named here.
 */
const blockingReasons = computed<string[]>(() => {
  const reasons: string[] = [];
  if (currentStep.value === 1) {
    if (handleState.value === 'resolving') reasons.push(t('governance.drepBlockedHandleResolving') as string);
    else if (paymentPending.value) reasons.push(t('governance.drepBlockedHandleUnresolved') as string);
    // The picture and the links are optional, so "fill in the required fields"
    // would send the reader looking for a field that is not the problem.
    const optional = (field: string): boolean => field === 'image' || field === 'references';
    if (issues.value.some((issue) => !optional(issue.field))) reasons.push(t('governance.drepBlockedProfile') as string);
    if (issues.value.some((issue) => issue.field === 'image')) reasons.push(t('governance.drepBlockedPicture') as string);
    if (issues.value.some((issue) => issue.field === 'references')) reasons.push(t('governance.drepBlockedLinks') as string);
    return reasons;
  }
  if (currentStep.value !== 2) return reasons;

  const url = anchorUrl.value.trim();
  if (!url) reasons.push(t('governance.drepBlockedNoUrl') as string);
  else if (url.length > MAX_ANCHOR_URL_LENGTH) {
    reasons.push(t('governance.drepBlockedUrlTooLong', { n: url.length, max: MAX_ANCHOR_URL_LENGTH }) as string);
  } else if (!anchorUrlValid.value) reasons.push(t('governance.drepBlockedUrlInvalid') as string);

  if (!anchorVerified.value) reasons.push(t('governance.drepBlockedNotVerified') as string);
  if (!acknowledged.value) reasons.push(t('governance.drepBlockedNotAcknowledged') as string);
  return reasons;
});

const continueLabel = computed(() => {
  if (currentStep.value !== 1) return t('governance.continueToReview');
  return t(updateMode.value ? 'governance.drepUpdateContinueToHost' : 'governance.continueToDeposit');
});

async function goToStep(step: number): Promise<void> {
  if (step > furthestStep.value) return;
  currentStep.value = step;
  // Jumping straight back to review must rebuild whatever the form now says.
  // Without this, the pill is a way around goNext's rebuild.
  if (step === 3 && buildIsStale.value) await buildRegistration();
}

function goBack(): void {
  showErrors.value = false;
  // Back from the first step of an update is back to the registered panel.
  if (ownUpdate.value && currentStep.value === 1) {
    leaveUpdate();
    return;
  }
  currentStep.value = Math.max(1, currentStep.value - 1);
}

async function goNext(): Promise<void> {
  if (!canContinue.value) {
    showErrors.value = true;
    return;
  }
  showErrors.value = false;
  currentStep.value += 1;
  furthestStep.value = Math.max(furthestStep.value, currentStep.value);
  if (currentStep.value === 3 && buildIsStale.value) await buildRegistration();
}

// ---------------------------------------------------------------------------
// Step 3: build, sign, submit
// ---------------------------------------------------------------------------

const txData = ref<Cardano.Tx | undefined>(undefined);
const building = ref(false);
const buildError = ref('');
const estimatedFee = ref('');
/** Set once a retirement has been built, so the panel swaps to the auth section. */
const retireTx = ref(false);
/** A registration or retirement submitted here, until it is seen to have happened. */
const submitted = ref<{ txId: string; act: OwnDRepAct } | null>(null);

/**
 * The anchor the built registration was built FOR. Empty when nothing is built.
 *
 * The transaction commits to a specific (url, hash) pair, so it stays valid only
 * while both still match the form. Comparing against this is what stops an
 * edited URL from being signed under a transaction anchored at the old one: the
 * watcher below clears eagerly, and this guard means no navigation path can
 * render or sign a stale build even if the clearing is bypassed.
 */
const builtFor = ref('');
const currentAnchor = computed(() => anchorIdentity(anchorUrl.value, anchor.value.hash));
const buildIsStale = computed(() => !(vaultMode ? !!vaultGov?.prepared.value : !!txData.value) || builtFor.value !== currentAnchor.value);

// Four decimals, not the formatter's default two: a network fee is fractional
// ADA and rounding it to cents hides most of it.
const feeDisplay = computed(() =>
  estimatedFee.value ? toCurrency(estimatedFee.value, false, 4) : t('common.notAvailable')
);

/** What every DRep build of this wallet sends: its credential, its change address, its inputs. */
interface OwnBuildRequest {
  drepCredentialHash: string;
  changeAddress: string;
  utxos: NexusTxInput[];
}

/**
 * Build with Nexus and keep the verified transaction. `build` picks the route (registration,
 * retirement or update); each of them refuses a transaction that is not what it asked for.
 */
async function buildTx(build: (request: OwnBuildRequest, network: string) => Promise<BuildTxResponse>): Promise<void> {
  const wallet = loggedWallet.value;
  const changeAddress = walletStore.keys?.payment?.[0]?.address;
  if (!wallet || !changeAddress || !drepCredentialHex.value) {
    buildError.value = t('errors.buildTransactionFailed');
    return;
  }

  building.value = true;
  buildError.value = '';
  try {
    const response = await build(
      {
        drepCredentialHash: drepCredentialHex.value,
        changeAddress,
        utxos: walletUtxosToNexusInputs(
          (walletStore.utxos ?? []) as Cardano.Utxo[],
          walletStore.collateral
        ),
      },
      wallet.network
    );
    if (!response.tx_cbor) throw new Error('Nexus returned an empty transaction CBOR');
    txData.value = Serialization.Transaction.fromCbor(HexBlob(response.tx_cbor)).toCore();
    estimatedFee.value = signedFeeLovelace(txData.value);
  } catch (error) {
    debugLog('BecomeDRep: build failed', error);
    buildError.value = t('errors.buildTransactionFailedReason', {
      reason: error instanceof Error ? error.message : t('errors.unknownError'),
    });
  } finally {
    building.value = false;
  }
}

/** Vault mode: the registration (or the new profile) as a vault proposal, reviewed in place. */
async function buildVaultCertificate(): Promise<void> {
  if (!vaultGov) return;
  const target = currentAnchor.value;
  builtFor.value = '';
  building.value = true;
  buildError.value = '';
  const docAnchor = { url: anchorUrl.value.trim(), dataHash: anchor.value.hash };
  const ok = await vaultGov.prepare(
    vaultUpdate
      ? { kind: 'drep_update', anchor: docAnchor }
      : { kind: 'drep_register', depositLovelace: drepDepositOf(networkStore.epochParams), anchor: docAnchor },
    t(vaultUpdate ? 'gerovault.drep.memo.update' : 'gerovault.drep.memo.register'),
  );
  building.value = false;
  if (ok) builtFor.value = target;
  else buildError.value = vaultGov.error.value ?? t('errors.buildTransactionFailed');
}

async function buildRegistration(): Promise<void> {
  if (vaultMode) {
    await buildVaultCertificate();
    return;
  }
  // Snapshot the anchor being built BEFORE the await, and record it only on
  // success, so a failed or superseded build never marks itself current.
  const target = currentAnchor.value;
  builtFor.value = '';
  const docAnchor = { anchorUrl: anchorUrl.value.trim(), anchorDataHash: anchor.value.hash };
  if (ownUpdate.value) {
    // Never built for a wallet that cannot sign it, so nothing reaches its device.
    if (updateRefusal.value) {
      buildError.value = updateRefusal.value;
      return;
    }
    signingOptions.successMessageKey = 'governance.drepUpdateTxSubmitted';
    // Its own route and its own check: an update that came back as a registration would lock a deposit.
    await buildTx((request, network) => nexusTxApi.buildDRepUpdateTx({ ...request, ...docAnchor }, network));
  } else {
    signingOptions.successMessageKey = 'governance.drepRegistrationTxSubmitted';
    await buildTx((request, network) => nexusTxApi.buildDRepRegistrationTx({ ...request, ...docAnchor, deregister: false }, network));
  }
  if (txData.value && !buildError.value) builtFor.value = target;
}

// ---------------------------------------------------------------------------
// Update profile: entering and leaving
// ---------------------------------------------------------------------------

/** Back to a first step with nothing built, verified or acknowledged. */
function resetFlow(): void {
  currentStep.value = 1;
  furthestStep.value = 1;
  showErrors.value = false;
  for (const field of Object.keys(touched)) delete touched[field];
  anchorUrl.value = '';
  verification.value = null;
  verifiedAgainst.value = '';
  ackPublic.value = false;
  ackInactivity.value = false;
  ackVotes.value = false;
  txData.value = undefined;
  builtFor.value = '';
  buildError.value = '';
  estimatedFee.value = '';
  retireTx.value = false;
}

/**
 * Put the current profile in the form, or empty it. Everything goes in through the form's own
 * state (the payment input, the picture link, the link rows), so it is validated, shown and
 * published exactly like what is typed. The link to the hosted FILE is never carried over: the new
 * file has another hash, and a link left pointing at the old file is a mismatch nobody here can see.
 */
function fillFrom(current: CurrentDRepProfile | null): void {
  const source = current?.profile;
  profile.givenName = source?.givenName ?? '';
  profile.objectives = source?.objectives ?? '';
  profile.motivations = source?.motivations ?? '';
  profile.qualifications = source?.qualifications ?? '';
  paymentInput.value = source?.paymentAddress ?? '';
  carriedAddress.value = paymentInput.value;
  // Set before the link, so the link's watcher sees the pair it belongs to.
  carriedImageUrl.value = source?.image?.contentUrl ?? '';
  imageUrl.value = carriedImageUrl.value;
  // The published fingerprint stands for the same hosted picture. A link with none asks for the file.
  imageFile.value = source?.image?.sha256 ? { name: '', sha256: source.image.sha256, published: true } : null;
  imagePreview.value = '';
  links.value = (source?.references ?? []).map((reference) => ({
    id: nextLinkId++,
    type: reference.type ?? 'Link',
    label: reference.label,
    uri: reference.uri,
  }));
  startedFromCurrent.value = !!source;
  notCarried.value = current?.notCarried ?? [];
}

function startUpdate(): void {
  if (vaultMode || !alreadyRegistered.value || updateRefusal.value || updatePending.value) return;
  resetFlow();
  // What was signed here is newest. Otherwise the directory's copy, unless this wallet's own history
  // shows a later certificate than the directory has caught up with: filling the form from that
  // older profile would publish it again over the newer one.
  const behind = own.standing.value.directoryBehind;
  fillFrom(signedProfile.value ?? (behind ? null : currentDRepProfile(own.record.value)));
  startedBehind.value = !signedProfile.value && behind;
  ownUpdate.value = true;
}

function leaveUpdate(): void {
  ownUpdate.value = false;
  resetFlow();
}

/**
 * The carried-over payment address, still as it came and not this wallet's own receive address.
 * It was neither typed here nor derived here, and it is published as where to send support.
 */
const carriedAddressIsForeign = computed(
  () => ownUpdate.value && !!carriedAddress.value && paymentInput.value.trim() === carriedAddress.value && !usingOwnAddress.value
);

async function startRetire(): Promise<void> {
  if (vaultMode) {
    if (!vaultGov) return;
    building.value = true;
    const ok = await vaultGov.prepare(
      { kind: 'drep_retire', depositLovelace: vaultRefund.value ?? drepDepositOf(networkStore.epochParams) },
      t('gerovault.drep.memo.retire'),
    );
    building.value = false;
    retireTx.value = ok;
    if (!ok && vaultGov.error.value) snackbar.setError(vaultGov.error.value);
    return;
  }
  // The builder emits UnregDRepCert and folds the deposit refund in as a
  // negative implicit deposit, so no anchor and no amount are sent.
  signingOptions.successMessageKey = 'governance.drepRetireTxSubmitted';
  await buildTx((request, network) => nexusTxApi.buildDRepRegistrationTx({ ...request, deregister: true }, network));
  retireTx.value = !!txData.value;
  if (buildError.value) snackbar.setError(buildError.value);
}

/**
 * Held as a named object so the retire branch can swap the confirmation copy:
 * the composable reads `successMessageKey` when the submit succeeds, not when
 * it is constructed, so registering and retiring do not have to share a
 * message. Both branches are mutually exclusive, so one signing state is enough.
 */
const signingOptions = {
  tx: txData,
  successMessageKey: 'governance.drepRegistrationTxSubmitted',
  onSuccess: (txId: string) => {
    const act: OwnDRepAct = ownUpdate.value ? 'update' : retireTx.value ? 'retire' : 'register';
    // The wallet's own note of what this transaction does: for the minutes after it confirms the
    // stored row has no body, and the directory will not show it for hours (ownDRep.ts).
    own.noteSubmission({ txId, act, at: Date.now(), ...(act === 'retire' ? {} : { anchorHash: anchor.value.hash }) });
    // An update leaves the DRep registered: back to its panel, which says the update is on its way.
    if (act === 'update') {
      updateSubmitted.value = txId;
      signedProfile.value = {
        profile: {
          givenName: profile.givenName,
          objectives: profile.objectives,
          motivations: profile.motivations,
          qualifications: profile.qualifications,
          paymentAddress: profile.paymentAddress ?? '',
          image: profile.image?.contentUrl.trim() ? { ...profile.image, contentUrl: profile.image.contentUrl.trim() } : null,
          references: (profile.references ?? []).filter((reference) => reference.label.trim() !== '' && reference.uri.trim() !== ''),
        },
        notCarried: [],
      };
      leaveUpdate();
      return;
    }
    submitted.value = { txId, act };
  },
  /**
   * Asked before every signature, whatever asks for it (the button, a PassKey, a device). The
   * review step only RENDERS a build that matches the form; this is the same rule where the
   * signature is made, so a build for an earlier link or an earlier document is never signed.
   */
  beforeSign: async (): Promise<string | null> => {
    if (ownUpdate.value && updateRefusal.value) return updateRefusal.value;
    if (!retireTx.value && buildIsStale.value) return t('governance.noTransactionToSign') as string;
    return null;
  },
};

const {
  loading,
  spendingPassword,
  isSubmit,
  isBT,
  passwordRules,
  isPrfWallet,
  handleSign,
  resetState,
  handlePassKeySuccess,
  handlePassKeyError,
  handlePassKeyAuthSuccess,
  handlePassKeyAuthError,
  setPasswordFieldRef,
  overlay,
  keystoneType,
  keystoneCbor,
  onKeystoneScan,
  onKeystoneError,
  onKeystoneProgress,
} = useTransactionSigning(signingOptions);

async function sign(): Promise<void> {
  await handleSign();
}

// Changing EITHER half of the anchor invalidates the review step. Editing the
// profile changes the hash and also breaks the hosted-file verification; editing
// the URL alone leaves the document untouched but still points the certificate
// somewhere else, and that is just as permanent. Both drop the built
// transaction and pull the flow back to step 2.
watch(currentAnchor, () => {
  if (furthestStep.value > 2 && currentStep.value < 3) furthestStep.value = 2;
  txData.value = undefined;
  vaultGov?.reset();
  builtFor.value = '';
});

// Vault mode: once proposed, the proposal's own page shows its signers and how to share it.
if (vaultGov) {
  watch(() => vaultGov.phase.value, phase => {
    if (phase === 'proposed') void vaultGov.openProposal();
  });
}

// ---------------------------------------------------------------------------
// Registration state: on-chain lookup plus the pending-tx scan
// ---------------------------------------------------------------------------

/** This wallet's own DRep: its own history first, the directory when that is silent (ownDRep.ts). */
const own = useOwnDRep();

// A vault's DRep is read from the chain's record alone.
const vaultRegistered = ref(false);
const vaultChecking = ref(vaultMode);
const vaultLookupFailed = ref(false);

const alreadyRegistered = computed(() => (vaultMode ? vaultRegistered.value : own.standing.value.registered === true));
/** Nothing says either way yet. */
const checkingRegistration = computed(() =>
  vaultMode ? vaultChecking.value : own.standing.value.registered === null && !own.lookup.value.failed
);
/**
 * Unknown is neither registered nor unregistered: with no answer from the directory and nothing in
 * the wallet's own history, no transaction flow is offered, only a retry.
 */
const registrationLookupFailed = computed(() =>
  vaultMode ? vaultLookupFailed.value : own.standing.value.registered === null && own.lookup.value.failed
);
/** The directory still shows this DRep as it was before this wallet's newest certificate. */
const directoryBehind = computed(() => !vaultMode && own.standing.value.directoryBehind);

/**
 * The DRep certificate each of this wallet's pending transactions carries, if any. Mirrors the
 * scan useDelegation uses: every pending tx is checked, because an unrelated pending send must
 * not hide these states.
 */
const pendingDRepCertificates = computed(() =>
  vaultMode
    ? []
    : (walletStore.transactions ?? []).filter((tx) => tx.pending && isCardanoTx(tx)).map((tx) => drepCertificateKind(tx))
);

/** True while a registration or retirement is submitted but not yet confirmed. */
const registrationPending = computed(() => pendingDRepCertificates.value.includes('registration'));

/**
 * True while a profile update is submitted but not yet confirmed. It does not use the "syncing"
 * panel: the DRep stays registered throughout, so the registered panel says it and holds the next
 * update back until this one is in a block.
 */
const updatePending = computed(() => pendingDRepCertificates.value.includes('update'));
/** Also from the submit here until the wallet's history holds the transaction, pending row or not. */
const updateInFlight = computed(
  () => updatePending.value || (!!updateSubmitted.value && !isConfirmedInHistory(walletStore.transactions, updateSubmitted.value))
);
watch(updateInFlight, (inFlight) => {
  if (!inFlight) updateSubmitted.value = '';
});

/** Submitted here, and the wallet's own history does not hold it as confirmed yet. */
const awaitingOwn = computed(() => !!submitted.value && !isConfirmedInHistory(walletStore.transactions, submitted.value.txId));

/**
 * The waiting state of a registration or retirement: from the submit (or a pending transaction found
 * on load) until the wallet's own history holds it as confirmed. It ends by itself. It used to be
 * a flag nothing ever cleared, and the only thing that could have cleared it was a directory that
 * takes hours to show a registration.
 */
const showSyncing = computed(() => !vaultMode && (registrationPending.value || awaitingOwn.value));

/** What was submitted has happened: the panel that follows is decided by `alreadyRegistered`. */
function settleSubmitted(): void {
  if (!submitted.value) return;
  submitted.value = null;
  resetFlow();
}
watch(awaitingOwn, (waiting) => {
  if (!waiting) settleSubmitted();
});

/** A registered DRep of this wallet, on its own panel: the page is "My DRep", not an invitation. */
const ownRegistered = computed(() => !vaultMode && alreadyRegistered.value && !showSyncing.value && !checkingRegistration.value);
const pageTitleKey = computed(() => ownUpdate.value
  ? 'governance.drepUpdateTitle'
  : ownRegistered.value ? 'navigation.myDRep' : 'navigation.becomeDRep',
);

let lastLookupAt = 0;

async function loadRegistration(): Promise<void> {
  const wallet = loggedWallet.value;
  if (vaultMode) {
    vaultChecking.value = true;
    vaultLookupFailed.value = false;
    // The chain's record of the vault's DRep (Koios), as the vault's Governance tab reads it.
    if (!wallet || !drepIdDisplay.value) {
      vaultChecking.value = false;
      return;
    }
    try {
      const status = vaultDRepStatusOf(await koiosDRepSource(wallet.network)(drepIdDisplay.value));
      vaultRegistered.value = status.registered;
      vaultRefund.value = status.depositLovelace;
    } catch (error) {
      debugLog('BecomeDRep: vault DRep lookup failed', error);
      vaultLookupFailed.value = true;
    } finally {
      vaultChecking.value = false;
    }
    return;
  }
  if (!wallet || !drepIdDisplay.value) return;
  lastLookupAt = Date.now();
  // Never blanks the page: what is shown stays until the answer is in. A RETIRED DRep still has a
  // row, carrying registered:false (see isRegisteredDRep for the polarity).
  await own.refresh();
  // The directory agreeing with what was submitted ends the wait as well as the wallet's own history does.
  const waiting = submitted.value;
  if (waiting && own.lookup.value.loaded && !own.lookup.value.failed && isRegisteredDRep(own.record.value) === (waiting.act !== 'retire')) {
    settleSubmitted();
  }
}

onMounted(loadRegistration);
// Vault mode: the vault's DRep id is known once the vault has loaded.
watch(vaultContext, context => { if (context) void loadRegistration(); });

// While something is unresolved (a submitted transaction, or a directory that has not caught up),
// look again with growing delays; never on a fixed interval, and not while the page is hidden.
const unresolved = computed(() => !vaultMode && (showSyncing.value || directoryBehind.value));
useBoundedRecheck(unresolved, () => loadRegistration(), RECHECK_DELAYS_MS);

// This view is kept alive: coming back to it is when its answer is most likely out of date.
let onScreen = true;
onActivated(() => {
  onScreen = true;
  if (!vaultMode && Date.now() - lastLookupAt > 30_000) void loadRegistration();
  followUpdateLink();
});
onDeactivated(() => {
  onScreen = false;
});

/**
 * `?update=1` (My governance's "Update profile"): straight into the update, once it is known that
 * this DRep is registered. The mark is taken off the address so that Back, and a return to this
 * view, show the panel and not the form again.
 */
function followUpdateLink(): void {
  if (vaultMode || !onScreen || route.query['update'] !== '1') return;
  if (!alreadyRegistered.value || showSyncing.value || checkingRegistration.value) return;
  const query = { ...route.query };
  delete query['update'];
  void Promise.resolve(router.replace({ query })).catch(() => undefined);
  if (!ownUpdate.value) startUpdate();
}
watch([() => route.query['update'], alreadyRegistered, showSyncing, checkingRegistration], () => followUpdateLink(), { immediate: true });
</script>

<style scoped lang="scss">
.become-drep {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-5);
  padding: var(--g-s-4);
  max-width: var(--g-content-max);
}

.become-drep__header {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
}

.become-drep__intro {
  margin: 0;
  max-width: 68ch;
}

/* Step rail --------------------------------------------------------------- */

.become-drep__steps {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  list-style: none;
  padding: 0;
  margin: 0;
}

.become-drep__step + .become-drep__step {
  border-left: 1px solid var(--g-hairline-3);
  padding-left: var(--g-s-3);
}

.become-drep__step-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-2);
  background: none;
  border: 0;
  padding: 0;
  cursor: pointer;
  color: var(--g-text-3);
  transition: color var(--g-dur-fast) var(--g-ease);
}

.become-drep__step-btn:disabled {
  cursor: default;
}

.become-drep__step-btn--active .become-drep__step-label {
  color: var(--g-text-1);
}

.become-drep__step-dot {
  width: 24px;
  height: 24px;
  border-radius: var(--g-r-pill);
  border: 1px solid var(--g-hairline-3);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--g-text-3);
}

.become-drep__step-dot--active {
  border-color: var(--g-accent);
  color: var(--g-accent);
}

.become-drep__step-dot--done {
  background: var(--g-grad);
  border-color: transparent;
  color: var(--g-on-grad);
}

.become-drep__step-dot--done .v-icon {
  color: var(--g-on-grad);
}

/* Body layout ------------------------------------------------------------- */

.become-drep__body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 360px;
  gap: var(--g-s-4);
  align-items: start;
}

@media (max-width: 1100px) {
  .become-drep__body {
    grid-template-columns: minmax(0, 1fr);
  }
}

.become-drep__main,
.become-drep__side {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  min-width: 0;
}

.become-drep__content {
  padding: 0;
}

.become-drep__panel {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  padding: var(--g-s-5);
  border-radius: var(--g-r-card);
  border: 1px solid var(--g-hairline-2);
}

.become-drep__panel--tight {
  gap: var(--g-s-3);
  padding: var(--g-s-4);
}

.become-drep__panel-head {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
}

.become-drep__panel-head p,
.become-drep__panel-head h2,
.become-drep__panel-head h3 {
  margin: 0;
}

/* Fact cards -------------------------------------------------------------- */

.become-drep__facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--g-s-3);
}

.become-drep__fact {
  @include g-glass-tier(false);
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  padding: var(--g-s-4);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
}

.become-drep__id {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  word-break: break-all;
}

/* Hosting ----------------------------------------------------------------- */

.become-drep__hosting,
.become-drep__verify,
.become-drep__acks {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}

.become-drep__hosting-row {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  flex-wrap: wrap;
}

/* The sequence. A real <ol>, so the order is in the markup and not only in the
   visual rhythm — assistive tech gets "list, 4 items" rather than four headings
   that happen to sit near each other. */
.become-drep__host-steps {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  margin: 0;
  padding: 0;
  list-style: none;
}
.become-drep__host-step {
  display: grid;
  grid-template-columns: 24px minmax(0, 1fr);
  gap: var(--g-s-3);
  align-items: start;
}
.become-drep__host-num {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: var(--g-r-pill);
  border: 1px solid var(--g-hairline-2);
  background: var(--g-raised);
  color: var(--g-text-2);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.become-drep__host-body {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  min-width: 0;
}
.become-drep__host-title {
  color: var(--g-text-1);
  font-weight: 550;
}
/* The one step that is not in this app. Marked, not styled as an action, so it
   is not mistaken for something to click. */
.become-drep__host-away {
  margin-left: var(--g-s-2);
  padding: 2px var(--g-s-2);
  border-radius: var(--g-r-pill);
  border: 1px dashed var(--g-hairline-3);
  color: var(--g-text-3);
  white-space: nowrap;
}
.become-drep__host-note {
  margin: 0;
}
/* Collapsed by default: a value to cross-check, never a task. */
.become-drep__fingerprint {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
}
.become-drep__fingerprint-summary {
  cursor: pointer;
  color: var(--g-text-3);
}
.become-drep__fingerprint-summary:hover {
  color: var(--g-text-2);
}

.become-drep__hash {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  padding: var(--g-s-3);
  background: var(--g-raised);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
}

.become-drep__hash-value {
  word-break: break-all;
}

.become-drep__verify-head {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
}

.become-drep__verify p {
  margin: 0;
}

.become-drep__file-input {
  display: none;
}

.become-drep__ok {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  color: var(--g-success);
}

.become-drep__bad {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  color: var(--g-error);
}

/* Review summary ---------------------------------------------------------- */

.become-drep__summary {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  margin: 0;
}

.become-drep__summary-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-3);
}

.become-drep__summary-row dt,
.become-drep__summary-row dd {
  margin: 0;
}

.become-drep__summary-row--last {
  border-top: 1px solid var(--g-hairline-1);
  padding-top: var(--g-s-2);
}

.become-drep__summary-url {
  min-width: 0;
  overflow-wrap: anywhere;
  text-align: right;
}

/* Footer ------------------------------------------------------------------ */

.become-drep__footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-3);
}

.become-drep__footer-gap {
  flex: 1;
}

/* Sits beside the disabled button, so the reason and the thing it blocks are
   read together. Recessed: it is an explanation, not an error the reader made. */
.become-drep__blocked {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  color: var(--g-text-3);
  text-align: right;
  min-width: 0;
}

/* The reason beside a disabled "Update profile": on the left, where that button is. */
.become-drep__refused {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  color: var(--g-text-3);
  min-width: 0;
}

/* A plain name with its certificate tag under it, both right-aligned like every other value. */
.become-drep__summary-pair {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--g-s-1);
  min-width: 0;
}

.become-drep__own {
  display: flex;
  margin-top: calc(-1 * var(--g-s-1));
}

/* The two optional parts of the profile (picture, links), each set off from
   what is above it by a hairline rather than by a card of its own. */
.become-drep__group {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding-top: var(--g-s-4);
  border-top: 1px solid var(--g-hairline-1);
}

/* A file name is the owner's own text and can be any length. */
.become-drep__picture-file {
  min-width: 0;
  overflow-wrap: anywhere;
}

/* One link per row: what it is, what it is called, where it goes. Aligned to
   the top so a message under one field does not move its neighbours. */
.become-drep__link {
  display: grid;
  grid-template-columns: minmax(0, 0.8fr) minmax(0, 1fr) minmax(0, 1.6fr) auto;
  gap: var(--g-s-2);
  align-items: start;
}

@media (max-width: 720px) {
  .become-drep__link {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .become-drep__link > :not(.v-btn) {
    grid-column: 1;
  }
  .become-drep__link > .v-btn {
    grid-column: 2;
    grid-row: 1;
  }
}

/* The resolved handle. Deliberately shows the ADDRESS in full rather than
   truncating it: it is what will be published, and a reader confirming their own
   payment address needs to see all of it. */
.become-drep__handle {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-2);
  padding: var(--g-s-3);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-control);
  background: var(--g-raised);
}
.become-drep__handle-text {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
}
.become-drep__handle-address {
  color: var(--g-text-2);
  overflow-wrap: anywhere;
}

/* Preview ----------------------------------------------------------------- */

.become-drep__preview {
  @include g-glass-tier(false);
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding: var(--g-s-4);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
}

.become-drep__preview-head {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
}

.become-drep__avatar {
  width: 36px;
  height: 36px;
  border-radius: var(--g-r-control);
  background: var(--g-overlay);
  border: 1px solid var(--g-hairline-2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.become-drep__avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: inherit;
}

.become-drep__preview-name {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.become-drep__preview-links {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-1) var(--g-s-3);
  color: var(--g-text-2);
}

.become-drep__preview-links li {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  min-width: 0;
  overflow-wrap: anywhere;
}

.become-drep__preview-blurb {
  margin: 0;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.become-drep__preview-tags {
  display: flex;
  align-items: center;
  gap: var(--g-s-1);
  flex-wrap: wrap;
}

.become-drep__chip {
  padding: 2px var(--g-s-2);
  background: var(--g-overlay);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-chip);
  color: var(--g-text-2);
}

/* Notes and states -------------------------------------------------------- */

.become-drep__note {
  flex-direction: row;
  align-items: flex-start;
  border-color: var(--g-warning-line);
}

.become-drep__note p {
  margin: 0;
}

.become-drep__syncing {
  flex-direction: row;
  align-items: flex-start;
  gap: var(--g-s-3);
}

.become-drep__syncing-copy {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}

.become-drep__syncing-copy h2,
.become-drep__syncing-copy p {
  margin: 0;
}
</style>
